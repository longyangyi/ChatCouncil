import { DEFAULT_TIMES } from "./timing.js";
import { answerIssue, getRound, subscribeRounds } from "./round.js";

const DEFAULT_WAIT_MS = DEFAULT_TIMES.initial * 1000;

// 全程仅轮询 DOM 状态。不点击复制、不切换焦点，不读取编辑器草稿或调用平台发送方法。
// 手动模式继续复查已完成的回答，保留最新可选状态，但不自动转入互评。
export function createRoundMonitor({
  round,
  items,
  registry,
  onUpdate,
  onReady,
  onCountdown,
  onLimit,
  automatic = true,
  waitMs = DEFAULT_WAIT_MS,
  intervalMs = 900,
  stableMs = 3000,
  readTimeoutMs = 4500,
}) {
  const started = Date.now();
  const seats = new Map(
    items.map((item) => [
      item.instanceId,
      {
        item,
        changedAt: started,
        result: { state: "waiting" },
      },
    ]),
  );
  let stopped = false;
  let confirming = false;
  let until = 0;
  let countdown;
  const validWait = (value) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
  if (!validWait(waitMs)) waitMs = DEFAULT_WAIT_MS;
  const pending = new Set();
  const current = () => !stopped && round?.id != null && getRound(round.spaceId)?.id === round.id;
  const unsubscribe = subscribeRounds(() => {
    if (!current()) stop();
  });

  function stop() {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    for (const seat of seats.values()) clearTimeout(seat.timer);
    clearTimeout(countdown);
    if (until) onCountdown?.(0);
    onLimit?.(0);
    for (const cancel of pending) cancel();
  }

  function report() {
    if (!current()) return;
    const state = Object.fromEntries([...seats].map(([id, seat]) => [id, { ...seat.result }]));
    onUpdate?.(state);
    if (!current() || !automatic || confirming) return;
    const ready = Object.values(state).filter((entry) => entry.state === "ready").length;
    const waiting = Object.values(state).some(
      (entry) => !["ready", "failed"].includes(entry.state),
    );
    if (ready < 2 || !waiting) {
      if (until) arm(0);
    } else if (!until) {
      arm(Date.now() + waitMs);
    }
  }

  function reset(seat, state, reason) {
    seat.sample = undefined;
    seat.result = reason ? { state, reason } : { state };
  }

  function read(handle) {
    // 单次读取超时只释放这次请求，下次继续检测，不能因此判定整站失败。
    return new Promise((resolve) => {
      function finish(value) {
        clearTimeout(timer);
        pending.delete(cancel);
        resolve(value);
      }
      const cancel = () => finish(undefined);
      const timer = setTimeout(cancel, readTimeoutMs);
      pending.add(cancel);
      try {
        Promise.resolve(handle.getReviewStatus()).then(finish, cancel);
      } catch {
        cancel();
      }
    });
  }

  async function sample(id, seat) {
    if (!current() || seat.result.state === "failed") return;
    const target = getRound(round.spaceId).targets.get(id);
    if (!target) return reset(seat, "failed", "notTarget");
    if (seat.item.extractable === false) return reset(seat, "failed", "unavailable");
    if (target.state === "failed") return reset(seat, "failed", "sendFailed");
    if (target.state !== "sent") return reset(seat, "waiting");
    if (!round.question?.trim() || round.truncated) return reset(seat, "failed", "unknownQuestion");

    const handle = registry.get(id);
    if (handle && seat.item.appId && handle.appId && seat.item.appId !== handle.appId)
      return reset(seat, "failed", "changedChat");
    if (seat.handle && seat.handle !== handle) return reset(seat, "failed", "changedChat");
    if (handle) seat.handle = handle;
    const status = handle ? await read(handle) : undefined;
    if (!current()) return;
    if (handle && registry.get(id) !== handle) return reset(seat, "failed", "changedChat");

    const now = Date.now();
    const text = status?.reply;
    const conversation = status?.conversation;
    const issue = answerIssue(round, id, text, status);
    if (issue === "busy") return reset(seat, "busy", "busy");
    if (issue) {
      // 轮询可能先看到上一轮的用户气泡或票据，暂时保留等待状态。
      if (issue === "tooLarge" || issue === "changedChat") return reset(seat, "failed", issue);
      return reset(seat, "waiting", issue === "empty" ? undefined : issue);
    }
    if (seat.conversation && conversation !== seat.conversation)
      return reset(seat, "failed", "changedChat");
    if (conversation) seat.conversation = conversation;

    // 每次文本变化、进入生成态或读取失败都会打断稳定计时。已就绪的页面也继续检查，
    // 防止其在等待其他平台期间开始续写、切换对话或收到单独追问。
    if (!seat.sample || seat.sample.text !== text || seat.sample.conversation !== conversation) {
      seat.sample = { text, conversation, since: now, reads: 1 };
    } else {
      seat.sample.reads++;
    }
    seat.result =
      seat.sample.reads >= 3 && now - seat.sample.since >= stableMs
        ? { state: "ready", text, conversation }
        : { state: "reading" };
  }

  function finish() {
    if (!current()) return;
    const candidates = [];
    for (const [id, seat] of seats) {
      if (seat.result.state !== "ready" || registry.get(id) !== seat.handle) continue;
      const { name, platform, appId } = seat.item;
      const { text, conversation } = seat.result;
      candidates.push({ id, appId, name: name || platform || appId, text, conversation });
    }
    stop();
    if (automatic && candidates.length >= 2) onReady?.(candidates);
  }

  // 每个页面独立轮询。一个未响应的 iframe 不得拖慢其他平台进入手动可选状态。
  const terminal = (seat) => ["ready", "failed"].includes(seat.result.state);
  function complete() {
    const entries = [...seats.values()];
    return (
      entries.filter((seat) => seat.result.state === "ready").length >= 2 &&
      entries.every((seat) => terminal(seat) && !seat.checking)
    );
  }

  function schedule(id, seat) {
    if (!current() || seat.checking || seat.result.state === "failed") return;
    // 手动模式及尚未凑齐两份的长时间等待无需密集读取。检测到新正文后恢复常规频率。
    const quiet = !until && seat.result.state !== "reading" && Date.now() - seat.changedAt >= 30000;
    const delay = quiet ? Math.max(3000, intervalMs) : intervalMs;
    seat.timer = setTimeout(() => poll(id, seat), delay);
  }
  async function check(id, seat) {
    seat.checking = sample(id, seat).catch(() => {
      if (current()) reset(seat, "failed", "unavailable");
    });
    await seat.checking;
    seat.checking = false;
  }

  async function poll(id, seat) {
    if (!current() || confirming) return;
    const previous = seat.result;
    await check(id, seat);
    if (!current() || confirming) return;
    if (
      previous.state !== seat.result.state ||
      previous.text !== seat.result.text ||
      previous.reason !== seat.result.reason
    ) {
      seat.changedAt = Date.now();
      report();
    }
    if (!current()) return;
    if (automatic && complete()) return verify();
    schedule(id, seat);
  }

  // 收齐提前交接和两份初答后的单一倒计时，共用最后一次复核。
  // 先冻结候选名单，再核对原来的每个页面，截止后才完成的回答不会被补进来。
  async function verify(cutoff = 0) {
    if (!current() || confirming || (cutoff && cutoff !== until)) return;
    confirming = true;
    clearTimeout(countdown);
    const candidates = [...seats].filter(([, seat]) => seat.result.state === "ready");
    for (const seat of seats.values()) clearTimeout(seat.timer);
    await Promise.all(
      candidates.map(async ([id, seat]) => {
        if (seat.checking) await seat.checking;
        if (current() && seat.result.state === "ready") await check(id, seat);
      }),
    );
    if (!current()) return;

    const verified = new Set();
    for (const [id, seat] of candidates) {
      if (seat.result.state !== "ready") continue;
      if (registry.get(id) !== seat.handle) reset(seat, "failed", "changedChat");
      else verified.add(id);
    }
    const countdownDue = cutoff !== 0 && until === cutoff;
    if (countdownDue && verified.size >= 2) {
      for (const [id, seat] of seats) {
        if (seat.result.state !== "failed" && !verified.has(id)) reset(seat, "failed", "timeout");
      }
      report();
      return finish();
    }
    confirming = false;
    // 复查期间用户可能调整剩余时间，或者已就绪页面开始续写。使用最新期限继续轮询。
    if (countdownDue) arm(0);
    report();
    if (!current()) return;
    if (automatic && complete()) {
      if ([...seats].some(([id, seat]) => seat.result.state === "ready" && !verified.has(id))) {
        return verify();
      }
      return finish();
    }
    scheduleCountdown();
    for (const [id, seat] of seats) schedule(id, seat);
  }

  // 复核期间允许延长或修改时长。复核结束后按最新期限继续，不并发启动第二次复核。
  function scheduleCountdown() {
    clearTimeout(countdown);
    if (!current() || confirming || !until) return;
    const end = until;
    countdown = setTimeout(() => verify(end), Math.max(0, end - Date.now()));
  }

  function arm(time) {
    until = time;
    scheduleCountdown();
    onCountdown?.(until);
  }

  stop.setWaitMs = (ms) => {
    if (!current() || !validWait(ms)) return;
    waitMs = ms;
    if (until) arm(Date.now() + waitMs);
  };
  stop.extend = () => {
    if (current() && until) arm(Math.max(until, Date.now()) + waitMs);
  };

  // 让调用方有机会在首次回调中同步调用返回的停止函数。
  queueMicrotask(() => {
    if (!current() || !seats.size) return stop();
    report();
    for (const [id, seat] of seats) void poll(id, seat);
  });
  return stop;
}
