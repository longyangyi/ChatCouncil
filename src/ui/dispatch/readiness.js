import { getFrameState } from "../../shared/hub.js";

const TIMEOUTS = {
  loading: {
    from: "start",
    ms: 20000,
  },
  load_failed: {
    from: "failure",
    ms: 2000,
  },
  no_agent: {
    from: "load",
    ms: 10000,
  },
  agent_waiting: {
    from: "agent",
    ms: 15000,
  },
};
const LOADING_STATES = new Set(["loading", "load_failed", "no_agent"]);
export function watchReadiness({
  status,
  registry,
  onEvent,
  now = Date.now,
  setTimer = (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref?.();
    return timer;
  },
  clearTimer = (timer) => clearTimeout(timer),
}) {
  const stalls = new Map();
  const readyNavigation = new Map();
  const timers = new Map();
  const report = (instanceId, event) => {
    const handle = registry.get(instanceId);
    const trace = status.trace(instanceId);
    if (handle && trace)
      try {
        onEvent({
          ...event,
          app_id: handle.appId,
          page_site: trace.site,
          panel_visible: +!!trace.visible,
          login_required: +(status.get(instanceId).gate === "login"),
          elapsed_ms: Math.max(0, Math.round(event.elapsed_ms)),
        });
      } catch {}
  };
  function handleStall(instanceId, frameState) {
    const trace = status.trace(instanceId);
    const timestamp = now();
    const stall = stalls.get(instanceId);
    // 用导航序号去重，避免同一页面因多次状态变更而重复报告或刷新。
    if (stall?.reported === trace.navigation) return;
    if (stall) {
      stall.reported = trace.navigation;
      stall.reloaded &&
        stall.autoReload === "reloaded" &&
        ((stall.autoReload = "used"),
        report(instanceId, {
          result: "not_recovered",
          frame_state: frameState,
          auto_reload: "used",
          elapsed_ms: timestamp - trace.startedAt,
        }));
      return;
    }
    // 登录或验证时保留页面。内容脚本尚未响应时，也要避免刷新用户已操作过的页面。
    const autoReload =
      !LOADING_STATES.has(frameState) || status.get(instanceId).gate
        ? "ineligible"
        : frameState === "no_agent" && trace.interactedAt !== undefined
          ? "interacted"
          : "reloaded";
    if (
      (stalls.set(instanceId, {
        state: frameState,
        autoReload,
        stalledAt: timestamp,
        reloaded: autoReload === "reloaded",
        reported: trace.navigation,
      }),
      report(instanceId, {
        result: "stalled",
        frame_state: frameState,
        auto_reload: autoReload,
        elapsed_ms: timestamp - trace.startedAt,
      }),
      autoReload === "reloaded")
    )
      try {
        registry.get(instanceId)?.reload?.();
      } catch {}
  }
  function checkInstance(instanceId) {
    const trace = status.trace(instanceId);
    const previous = timers.get(instanceId);
    if (!trace) {
      previous && clearTimer(previous.timer);
      timers.delete(instanceId);
      stalls.delete(instanceId);
      readyNavigation.delete(instanceId);
      return;
    }
    const frameState = getFrameState(status.get(instanceId), trace);
    if (frameState === "ready") {
      readyNavigation.set(instanceId, trace.navigation);
      const stall = stalls.get(instanceId);
      stall &&
        (stalls.delete(instanceId),
        report(instanceId, {
          result: "recovered",
          frame_state: stall.state,
          auto_reload: stall.autoReload,
          elapsed_ms: now() - stall.stalledAt,
        }));
    }
    const timeout = TIMEOUTS[frameState];
    const since =
      !timeout || readyNavigation.get(instanceId) === trace.navigation
        ? undefined
        : timeout.from === "start"
          ? trace.startedAt
          : timeout.from === "load"
            ? trace.loadedAt
            : timeout.from === "agent"
              ? trace.agentAt
              : trace.failedAt;
    const key = since === undefined ? "" : `${trace.navigation}:${frameState}`;
    if (
      previous?.key === key ||
      (previous && clearTimer(previous.timer),
      timers.delete(instanceId),
      since === undefined || stalls.get(instanceId)?.reported === trace.navigation)
    )
      return;
    const timer = setTimer(
      () => {
        if (timers.get(instanceId)?.timer !== timer) return;
        timers.delete(instanceId);
        // 定时器触发时重新核对导航序号和状态，丢弃过期的超时事件。
        const latest = status.trace(instanceId);
        latest?.navigation === trace.navigation &&
          getFrameState(status.get(instanceId), latest) === frameState &&
          handleStall(instanceId, frameState);
      },
      Math.max(0, since + timeout.ms - now()),
    );
    timers.set(instanceId, {
      key,
      timer,
    });
  }
  const refresh = () => {
    const traced = new Set(status.traced());
    for (let instanceId of new Set([...traced, ...timers.keys(), ...stalls.keys()]))
      checkInstance(instanceId);
  };
  const unsubscribe = status.subscribe(refresh);
  refresh();
  return () => {
    unsubscribe();
    for (let { timer } of timers.values()) clearTimer(timer);
    timers.clear();
  };
}
