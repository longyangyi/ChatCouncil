import { makeReview, makeFinal, parseReview, parseFinal, tally } from "./protocol.js";
import { normalizeTimes } from "./timing.js";

export const running = (phase) => phase === "reviewing" || phase === "finalizing";
export const live = (stage) =>
  ["opening", "queued", "uploading", "confirming", "manualSend", "waiting"].includes(stage);
const initial = { phase: "setup", jobs: [], attempts: [] };
const listKey = (kind) => (kind === "review" ? "jobs" : "attempts");
const stoppedJobs = (list, code) =>
  list.map((job) =>
    live(job.stage) ? { ...job, stage: "failed", deadline: 0, errorCode: code } : job,
  );

// 每次只允许一轮评审或整合。独立的控制器让补交、停止和重传只作用于指定站点。
export function createCouncil(deliver, { automatic = false, times } = {}) {
  let state = initial;
  let active;
  let limits = normalizeTimes(times);
  let auto = automatic === true;
  let held = false;
  const pending = new Map();
  const listeners = new Set();
  function update(patch) {
    state = { ...state, ...patch };
    listeners.forEach((notify) => notify());
  }
  function ratings(jobs) {
    const votes = jobs.map(({ id, ok, ranking, comments }) => ({
      voterId: id,
      ok,
      ranking,
      comments,
    }));
    return { votes, scores: tally(state.input.candidates, votes) };
  }
  function interrupt() {
    const previous = active;
    active = undefined;
    previous?.controller.abort();
  }
  function cancel() {
    if (!active) return;
    interrupt();
    update({
      phase: "cancelled",
      awaitingAuto: false,
      autoEnd: 0,
      jobs: stoppedJobs(state.jobs, "cancelled"),
      attempts: stoppedJobs(state.attempts, "cancelled"),
    });
  }
  async function task(phase, callback, patch = {}) {
    if (active) return;
    const batch = { controller: new AbortController(), tasks: new Set() };
    active = batch;
    update({ phase, problem: undefined, awaitingAuto: false, autoEnd: 0, ...patch });
    try {
      await callback(batch.controller.signal);
    } catch (error) {
      if (!batch.controller.signal.aborted) {
        console.error("[Council]", error);
        cancel();
        update({ problem: "unexpected" });
      }
    } finally {
      if (active === batch) active = undefined;
    }
  }
  function storeResult(key, index, result) {
    const entries = state[key].map((job, i) =>
      i === index ? { ...job, ...result, deadline: 0, stage: result.ok ? "valid" : "failed" } : job,
    );
    update({ [key]: entries, ...(key === "jobs" ? ratings(entries) : {}) });
  }
  function setTimes(values) {
    const previous = limits;
    limits = normalizeTimes(values);
    for (const job of pending.values()) job.reschedule(previous);
    if (state.awaitingAuto && limits.rank !== previous.rank)
      update({ autoEnd: Date.now() + limits.rank * 1000 });
  }
  // 切换模式不取消已发出的消息。手动模式下禁止自动开评、整合、递补和倒计时投递。
  function setAutomatic(enabled) {
    if (auto === enabled) return;
    auto = enabled;
    held = false;
    for (const job of pending.values()) job.changeMode();
    if (!auto) update({ awaitingAuto: false, autoEnd: 0 });
    else if (state.phase === "decision" && state.scores?.winnerId && !state.attempts.length)
      scheduleAuto();
  }
  function hold() {
    held = true;
    if (state.awaitingAuto) update({ awaitingAuto: false, autoEnd: 0 });
  }
  function scheduleAuto() {
    const awaitingAuto = auto && !held && !!state.scores?.winnerId;
    update({
      phase: "decision",
      awaitingAuto,
      autoEnd: awaitingAuto ? Date.now() + limits.rank * 1000 : 0,
    });
  }
  async function request(
    kind,
    index,
    candidate,
    packet,
    signal,
    { retryOf, receiveOnly = false } = {},
  ) {
    const key = listKey(kind);
    const instanceId = candidate.id;
    const local = new AbortController();
    const combined = AbortSignal.any([signal, local.signal]);
    let timeout,
      deadline = 0,
      stage = "opening",
      failureCode = "cancelled";
    const patch = (fields) => {
      if (!combined.aborted)
        update({ [key]: state[key].map((job, i) => (i === index ? { ...job, ...fields } : job)) });
    };
    const schedule = (ms) => {
      clearTimeout(timeout);
      deadline = ms ? Date.now() + ms : 0;
      if (ms)
        timeout = setTimeout(() => {
          if (!auto || combined.aborted) return;
          failureCode =
            stage === "uploading" || stage === "queued"
              ? "uploadTimeout"
              : stage === "opening"
                ? "notReady"
                : stage === "manualSend"
                  ? "notSubmitted"
                  : stage === "confirming"
                    ? "notConfirmed"
                    : "timeout";
          local.abort();
        }, ms);
    };
    const progress = (next) => {
      if (combined.aborted) return;
      stage = next;
      patch({ stage, deadline });
    };
    const stopped = new Promise((resolve) =>
      combined.addEventListener("abort", () => resolve({ ok: false, errorCode: failureCode }), {
        once: true,
      }),
    );
    // 每个站点每个阶段只有一个截止时间。挂载附件、点击和读回复不重置它。
    // 手动模式撤销已经安排的计时器，给迟到的回复保留无限等待时间。
    const startClock = () => {
      if (combined.aborted) return;
      schedule(auto ? limits[kind] * 1000 : 0);
      patch({ deadline });
    };
    const control = {
      abort: () => local.abort(),
      changeMode: startClock,
      reschedule: (previous) => {
        if (auto && previous[kind] !== limits[kind]) startClock();
      },
      extend: () => {
        if (!auto || !deadline || combined.aborted) return;
        schedule(Math.max(0, deadline - Date.now()) + limits[kind] * 1000);
        patch({ deadline });
      },
    };
    pending.set(packet.token, control);
    patch({ instanceId, packet, retryOf, receiveOnly });
    startClock();
    progress("opening");
    let result;
    try {
      combined.throwIfAborted();
      result = await Promise.race([
        stopped,
        deliver({
          candidate,
          packet,
          kind,
          instanceId,
          signal: combined,
          progress,
          retryOf,
          receiveOnly,
          expiresAt: () => deadline || Infinity,
        }),
      ]);
    } catch (error) {
      result = { ok: false, errorCode: error?.code || "unavailable" };
    } finally {
      clearTimeout(timeout);
      if (pending.get(packet.token) === control) pending.delete(packet.token);
    }
    signal.throwIfAborted();
    if (state[key][index]?.manual) return state[key][index];
    if (local.signal.aborted) result = { ok: false, errorCode: failureCode };
    if (!result.ok) result = { ...result, failedAt: stage };
    storeResult(key, index, result);
    return result;
  }
  function previousPacket(job) {
    if (!job?.packet) return;
    if (
      job.retryOf &&
      [
        "upload_cleanup_required",
        "draft_not_empty",
        "upload_duplicate",
        "login",
        "notReady",
        "unavailable",
        "closedChat",
        "changedChat",
      ].includes(job.errorCode)
    )
      return job.retryOf;
    return { filename: job.packet.filename, prompt: job.packet.prompt };
  }
  async function synthesize(id, signal, { previous, receiveOnly = false, oneOnly = false } = {}) {
    signal.throwIfAborted();
    const { input, votes, scores } = state;
    if (input.combined) {
      const selected = state.jobs.find((job) => job.id === id && job.ok);
      if (!selected?.text) return update({ phase: "decision" });
      update({ phase: "done", writer: id, final: { id, instanceId: id, text: selected.text } });
      return;
    }
    const eligible = scores.rows.filter((row) => row.eligible);
    const first = eligible.find((row) => row.id === id);
    if (!first) {
      update({ phase: "decision" });
      return;
    }
    const order = [
      first,
      ...eligible.filter((row) => row !== first && !state.attempts.some((a) => a.id === row.id)),
    ];
    update({ phase: "finalizing", writer: id, awaitingAuto: false, autoEnd: 0 });
    for (const row of order) {
      signal.throwIfAborted();
      // 切回手动后，本次整合可正常返回，不能继续向下一站自动发送。
      if (row !== first && (!auto || held || oneOnly)) break;
      const candidate = input.candidates.find((item) => item.id === row.id);
      const packet = receiveOnly ? previous.packet : makeFinal({ ...input, votes, tally: scores });
      const index = previous ? state.attempts.indexOf(previous) : state.attempts.length;
      const attempts = state.attempts.slice();
      attempts[index] = { id: row.id, stage: "queued" };
      update({ writer: row.id, attempts });
      const result = await request("final", index, candidate, packet, signal, {
        retryOf: previousPacket(previous),
        receiveOnly,
      });
      signal.throwIfAborted();
      if (result.ok) {
        update({ phase: "done", final: { ...result, id: row.id, instanceId: row.id } });
        return;
      }
      previous = undefined;
    }
    update({ phase: "decision", problem: "finalFailed" });
  }
  function launch(index, previous, receiveOnly = false) {
    const batch = active;
    const { input } = state;
    const candidate = input.candidates[index];
    const packet = receiveOnly ? previous.packet : makeReview({ ...input, orderIndex: index });
    const promise = request("review", index, candidate, packet, batch.controller.signal, {
      retryOf: previousPacket(previous),
      receiveOnly,
    });
    batch.tasks.add(promise);
    const remove = () => batch.tasks.delete(promise);
    promise.then(remove, remove);
  }
  // 评审未收齐时可以单独重传失败项。所有同批任务结束之后才检查自动整合条件。
  async function collect(signal, indices, previous, receiveOnly = false) {
    const batch = active;
    for (const index of indices) {
      signal.throwIfAborted();
      launch(index, previous[index], receiveOnly);
    }
    while (batch.tasks.size) {
      await Promise.race(batch.tasks);
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    const { scores, input, jobs } = state;
    if (input.combined && scores?.winnerId && jobs.every((job) => job.ok)) {
      await synthesize(scores.winnerId, signal);
      return;
    }
    if (!auto || held || !scores?.winnerId) {
      update({ phase: "decision" });
      return;
    }
    if (input.deferOnFailure && jobs.some((job) => !job.ok)) {
      scheduleAuto();
      return;
    }
    await synthesize(scores.winnerId, signal);
  }
  function review(input, retry = false) {
    if (active) return;
    held = false;
    const previous = retry ? state.jobs : [];
    const jobs = input.candidates.map((candidate, i) =>
      previous[i]?.ok ? previous[i] : { id: candidate.id, stage: "queued" },
    );
    state = { ...initial, input, jobs };
    if (retry) state = { ...state, ...ratings(jobs) };
    const indices = jobs.flatMap((job, i) => (job.ok ? [] : [i]));
    return task("reviewing", (signal) => collect(signal, indices, previous));
  }
  function recover(kind, index, token, receiveOnly = false) {
    const job = state[listKey(kind)]?.[index];
    if (!job?.packet || job.packet.token !== token || job.ok || job.stage !== "failed") return;
    if (kind === "final") {
      if (active || !["decision", "cancelled"].includes(state.phase)) return;
      return task("finalizing", (signal) =>
        synthesize(job.id, signal, { previous: job, receiveOnly, oneOnly: true }),
      );
    }
    if (!["reviewing", "decision", "cancelled"].includes(state.phase)) return;
    const previous = state.jobs;
    const jobs = previous.map((item, i) => (index === i ? { id: item.id, stage: "queued" } : item));
    const patch = { jobs, attempts: [], problem: undefined, awaitingAuto: false, autoEnd: 0 };
    if (active) {
      if (state.phase !== "reviewing") return;
      update(patch);
      launch(index, job, receiveOnly);
    } else {
      return task("reviewing", (signal) => collect(signal, [index], previous, receiveOnly), patch);
    }
  }
  // 提前确认冻结当前分数。未完成的本地投递和轮询可取消，已发出的消息不会被撤回。
  function confirm(expectedId, automaticRequest = false) {
    const id = state.scores?.leaderId;
    if (
      !id ||
      (expectedId && expectedId !== id) ||
      !["decision", "reviewing", "cancelled"].includes(state.phase)
    )
      return;
    if (automaticRequest && (!auto || !state.awaitingAuto || held || !state.scores.winnerId))
      return;
    interrupt();
    return task("finalizing", (signal) => synthesize(id, signal), {
      jobs: stoppedJobs(state.jobs, "closedVote"),
    });
  }
  function submitManual(kind, index, raw, token) {
    const key = listKey(kind);
    const job = state[key]?.[index];
    const allowed =
      kind === "review"
        ? ["reviewing", "decision", "cancelled"]
        : ["finalizing", "decision", "cancelled"];
    if (
      !allowed.includes(state.phase) ||
      !job?.packet ||
      job.ok ||
      (token && token !== job.packet.token)
    )
      return { ok: false, errorCode: "expired" };
    const parsed = kind === "review" ? parseReview(raw, job.packet) : parseFinal(raw, job.packet);
    if (!parsed.ok) return parsed;
    const result = { ...parsed, raw, manual: true, error: undefined, errorCode: undefined };
    if (kind === "review") {
      pending.get(job.packet.token)?.abort();
      storeResult(key, index, result);
      update({ attempts: [], problem: undefined, awaitingAuto: false, autoEnd: 0 });
      if (!active && state.input.combined && state.scores.winnerId && state.jobs.every((item) => item.ok))
        void synthesize(state.scores.winnerId, new AbortController().signal);
    } else {
      interrupt();
      const attempts = stoppedJobs(state.attempts, "cancelled");
      attempts[index] = { ...job, ...result, stage: "valid", deadline: 0 };
      update({
        phase: "done",
        problem: undefined,
        attempts,
        writer: job.id,
        final: { ...result, id: job.id, instanceId: job.id },
      });
    }
    return result;
  }
  return {
    nextWriter(id) {
      if (active || !state.attempts.length || !["decision", "cancelled"].includes(state.phase))
        return;
      const next = state.scores?.rows.find(
        (row) => row.eligible && !state.attempts.some((a) => a.id === row.id),
      );
      if (id === next?.id && id)
        return task("finalizing", (signal) => synthesize(id, signal, { oneOnly: true }));
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    get: () => state,
    review,
    confirm,
    submitManual,
    cancel,
    recover,
    setAutomatic,
    setTimes,
    skip: (token) => pending.get(token)?.abort(),
    extend: (token) => pending.get(token)?.extend(),
    hold,
    retry: () => review(state.input, true),
    reset() {
      cancel();
      state = initial;
      held = false;
      update({});
    },
  };
}
