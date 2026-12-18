import { message } from "antd";
import { normalizeTimes } from "../council/timing.js";
import * as React from "react";
import { useTranslation } from "react-i18next";
import { chatRegistry, chatStatus, optionsStore } from "../runtime/hub.js";
import { usePlatforms } from "../platforms/PlatformProvider.jsx";
import { usePlatformName } from "../platforms/names.js";
import { useHubEvent } from "../runtime/events.js";
import { useOptions } from "../hooks/useOptions.js";
import { createRoundMonitor } from "../council/monitor.js";
import {
  getRound,
  subscribeRounds,
  rememberAnswers,
  getOriginals,
  isCouncilReceipt,
} from "../council/round.js";
import { createCouncil, running } from "../council/session.js";
import { createDelivery } from "../council/transport.js";
import { MAX_REPLY_LENGTH } from "../../shared/reply-validation.js";

const deliver = createDelivery(chatRegistry, chatStatus);
const empty = {};

// 评审生命周期与窗口分离，切换对话会取消旧任务。
export function useReview(space, groups, presetIds) {
  const { i18n } = useTranslation();
  const { options } = useOptions();
  const { byId } = usePlatforms();
  const getName = usePlatformName();
  const round = React.useSyncExternalStore(subscribeRounds, () => getRound(space));
  const key = JSON.stringify([space, round?.id]);
  const items = groups.flatMap((group) =>
    group.chats
      .filter((chat) => byId.has(chat.appId))
      .map((chat) => ({
        name: getName(chat.appId).name,
        appId: chat.appId,
        instanceId: chat.instanceId,
      })),
  );
  const itemKey = JSON.stringify(items.map((item) => [item.instanceId, item.appId]));
  const monitor = React.useRef(null);
  const [deadline, setDeadline] = React.useState(0);
  // 3.1 把自动模式写为默认值。升级时使用新的模式键，只有本版显式开启才允许自动发起。
  const [automatic, setAutomatic] = React.useState(options?.councilMode === "auto");
  const [times, setTimes] = React.useState(() => normalizeTimes(options?.councilTimesV2));
  React.useEffect(() => setAutomatic(options?.councilMode === "auto"), [options?.councilMode]);
  const savedTimes = JSON.stringify(options?.councilTimesV2);
  React.useEffect(() => {
    setTimes(normalizeTimes(options?.councilTimesV2));
  }, [savedTimes]);
  const [tracker, setTracker] = React.useState(empty);
  const [overrides, setOverrides] = React.useState(empty);
  const [refresh, setRefresh] = React.useState(0);
  // 每个对话只保留最近一轮。返回已完成的对话时仍可查看分数，删除对话立即释放材料。
  const sessions = React.useRef(new Map());
  const session = React.useMemo(() => {
    const previous = sessions.current.get(space);
    return previous?.key === key ? previous.session : createCouncil(deliver, { automatic, times });
  }, [key]);
  React.useLayoutEffect(() => {
    sessions.current.set(space, { key, session });
    const keep = new Set([...presetIds, space]);
    for (const id of sessions.current.keys()) if (!keep.has(id)) sessions.current.delete(id);
  }, [space, key, session, presetIds]);
  const state = React.useSyncExternalStore(session.subscribe, session.get);
  React.useLayoutEffect(() => {
    session.setAutomatic(automatic);
  }, [session, automatic]);
  React.useLayoutEffect(() => {
    session.setTimes(times);
  }, [session, times]);
  React.useLayoutEffect(() => {
    monitor.current?.setWaitMs(times.initial * 1000);
  }, [times.initial]);
  const snapshot = getOriginals(space);
  const used = React.useRef(false);
  const latest = React.useRef();
  const ready = tracker.key === key ? tracker.answers : empty;
  const edits = overrides.key === key ? overrides.answers : empty;
  const question = snapshot?.question ?? round?.question ?? "";
  const entries = items.map((item) => {
    const id = item.instanceId;
    const prior = snapshot?.answers.get(id);
    const data = edits[id] ??
      (prior?.appId === item.appId ? { ...prior, state: "ready" } : ready[id]) ?? {
        state: "waiting",
      };
    return { ...item, ...data, id };
  });
  const valid = entries.filter(
    (item) => item.state === "ready" && item.text?.trim() && item.text.length <= MAX_REPLY_LENGTH,
  );
  const canStart = valid.length >= 2 && !!question.trim() && question.length <= MAX_REPLY_LENGTH;
  const isBusy = running(state.phase);
  const begin = (candidates) => {
    if (
      used.current ||
      session.get().phase !== "setup" ||
      getRound(space)?.id !== round?.id ||
      !question.trim() ||
      question.length > MAX_REPLY_LENGTH ||
      candidates.length < 2
    )
      return;
    const active = candidates.filter((c) =>
      items.some((item) => item.instanceId === c.id && item.appId === c.appId),
    );
    if (active.length < 2) return;
    used.current = true;

    const list = active.map(({ id, appId, name, text, conversation }) => ({
      id,
      appId,
      name,
      text,
      conversation,
    }));
    rememberAnswers(space, round, question, list);
    void session.review({
      question,
      candidates: list,
      language: i18n.language,
      deferOnFailure: true,
      combined: true,
    });
  };
  latest.current = {
    automatic,
    begin,
    autoEligible: !snapshot && !Object.keys(edits).length,
  };
  React.useLayoutEffect(() => {
    used.current = false;
    setDeadline(0);
    return () => session.cancel();
  }, [session]);
  const autoEligible = latest.current.autoEligible && automatic;
  React.useEffect(() => {
    setDeadline(0);
    if (!round || snapshot || state.phase !== "setup" || !items.length) return;
    let active = true;
    const stop = createRoundMonitor({
      round,
      items,
      registry: chatRegistry,
      automatic: autoEligible,
      waitMs: times.initial * 1000,
      onCountdown: autoEligible
        ? (value) => {
            if (active) setDeadline(value);
          }
        : undefined,
      onUpdate: (answers) => {
        if (active) setTracker({ key, answers });
      },
      onReady: (candidates) => {
        const current = latest.current;
        if (active && current.automatic && current.autoEligible) current.begin(candidates);
      },
    });
    monitor.current = stop;
    return () => {
      monitor.current = null;
      active = false;
      stop();
    };
  }, [key, itemKey, refresh, state.phase, !!snapshot, autoEligible]);
  const toggleAuto = () => {
    const enabled = !automatic;
    session.setAutomatic(enabled);
    setAutomatic(enabled);
    void optionsStore.patch({ councilMode: enabled ? "auto" : "manual" }).catch(() => {
      setAutomatic(false);
      session.setAutomatic(false);
      message.error("模式未保存，已切换为手动");
    });
  };
  const saveTimes = (values) => {
    const next = normalizeTimes(values);
    setTimes(next);
    void optionsStore
      .patch({ councilTimesV2: next })
      .catch(() => message.error("阶段等待时间仅在本页生效"));
  };
  const edit = (id, text, conversation) => {
    setOverrides({
      key,
      answers: {
        ...edits,
        [id]: { state: text.trim() ? "ready" : "waiting", text, conversation, manual: true },
      },
    });
  };
  const readCurrent = async () => {
    if (state.phase !== "setup") return;
    if (round?.question && !snapshot) {
      // 手动刷新也须经过稳定性和轮次核对，不能把刚生成的半句列为有效回答。
      setTracker(empty);
      setRefresh((n) => n + 1);
      return;
    }
    const answers = {};
    await Promise.all(
      items.map(async (item) => {
        const handle = chatRegistry.get(item.instanceId);
        if (!handle) return;
        const status = await handle.getReviewStatus().catch(() => null);
        if (status?.busy) return;
        let text = status?.reply;
        if (!text && !status?.userText) {
          const copy = await handle
            .extractLatestReply(new AbortController().signal)
            .catch(() => null);
          if (copy?.ok) text = copy.text;
        }
        if (text?.trim() && !isCouncilReceipt(text))
          answers[item.instanceId] = {
            state: "ready",
            text,
            conversation: status?.conversation,
            manual: true,
          };
      }),
    );
    if (getRound(space)?.id === round?.id && !used.current)
      setOverrides({ key, answers: { ...answers, ...edits } });
  };
  const start = () => {
    if (state.phase === "setup" && canStart) begin(valid);
  };
  useHubEvent("summarize", start);
  return {
    times,
    saveTimes,
    deadline,
    extend: () => monitor.current?.extend(),
    autoEligible,
    automatic,
    toggleAuto,
    entries,
    canStart,
    valid,
    edit,
    readCurrent,
    question,
    start,
    session,
    state,
    isBusy,
    round,
  };
}
