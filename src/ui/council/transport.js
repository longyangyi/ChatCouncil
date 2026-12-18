import { createSerialQueue } from "../../shared/workspace/queue.js";
import { serializeFiles } from "../../shared/file-transfer.js";
import { parseFinal, parseReview } from "./protocol.js";

const failure = (code) => Object.assign(new Error(code), { code });
const READY_TIMEOUT = 20000;
const UPLOAD_TIMEOUT = 155000;
const ANSWER_TIMEOUT = 240000;

function bounded(promise, signal, ms, code) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(reject, signal.reason);
    const timer = setTimeout(() => finish(reject, failure(code)), ms);
    function finish(callback, value) {
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      callback(value);
    }
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(promise).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    );
  });
}
const pause = (ms, signal) =>
  bounded(new Promise((resolve) => setTimeout(resolve, ms)), signal, ms + 1000, "timeout");

async function waitForPage(instanceId, signal, registry, status) {
  const deadline = Date.now() + READY_TIMEOUT;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const handle = registry.get(instanceId);
    const state = status.get(instanceId);
    if (!handle) throw failure("closedChat");
    if (state.gate) throw failure("login");
    if (
      handle &&
      state.ready &&
      !state.waiting &&
      Date.now() - (status.readySince(instanceId) ?? 0) > 700
    )
      return handle;
    await pause(250, signal);
  }
  throw failure("notReady");
}

async function readStatus(handle, signal, prompt) {
  try {
    return await bounded(handle.getReviewStatus(prompt), signal, 4500, "unavailable");
  } catch {
    signal.throwIfAborted();
    return { error: "unavailable" };
  }
}

// 按钮收到一次操作后，页面可能切换路由，让 postMessage 的返回值丢失。
// 提交通知只允许进入确认阶段，不代表附件或消息已经送达，更不能据此自动重发。
async function sendOnce(handle, packet, files, before, signal, progress, retryOf) {
  const request = new AbortController();
  let attempted = false;
  let timer;
  let notify;
  const attempt = new Promise((resolve) => {
    notify = () => {
      if (attempted || signal.aborted || request.signal.aborted) return;
      attempted = true;
      progress("confirming");
      timer = setTimeout(() => resolve(null), 1800);
    };
  });
  try {
    const operation = handle.send({
      text: packet.prompt,
      files,
      signal: AbortSignal.any([signal, request.signal]),
      requireAttachment: true,
      retryOf,
      conversation: before.conversation,
      waitForSendButton: true,
      onDispatch: notify,
    });
    const sent = await bounded(
      Promise.race([operation, attempt]),
      signal,
      UPLOAD_TIMEOUT,
      "uploadTimeout",
    );
    signal.throwIfAborted();
    if (attempted) return;
    if (sent?.ok && sent.status === "executed" && sent.attached === true) {
      progress("confirming");
      return;
    }
    const detail = sent?.error?.detail;
    if (
      typeof detail === "string" &&
      /^(?:upload_|draft_|editor_|fill_|button_|changedChat|login)/.test(detail)
    )
      throw failure(detail);
    if (sent?.error?.type === "notReady") throw failure("notReady");
    throw failure(sent?.error?.type === "attachFailed" ? "attachment" : "sendFailed");
  } catch (error) {
    signal.throwIfAborted();
    if (!attempted) throw error;
  } finally {
    clearTimeout(timer);
    request.abort();
  }
}

const normalize = (value) => (value ?? "").replace(/[\s\u200B\uFEFF]+/g, "");
const receiptHeader =
  /^(?:[\s`~#*>_]*)(?:(?:text|plaintext)\s+)?(?:REVIEW|FINAL|INCOMPLETE)\s+([0-9A-F]{12})\b/i;

// 独立跟踪“编辑器被清空”和“页面已有新消息”。清空或附件消失本身都不是成功凭据。
export function submissionState(status, before, packet) {
  const reply = status.reply?.trim();
  const header = reply && receiptHeader.exec(reply);
  const current = header && header[1].toUpperCase() === packet.token;
  const lastUser = normalize(status.userText);
  const question = normalize(packet.prompt);
  if (
    current ||
    status.busy ||
    (lastUser &&
      lastUser !== normalize(before.userText) &&
      (lastUser.includes(question) || lastUser.includes(packet.filename)))
  )
    return "received";
  if (status.composer === "pending") return "pending";
  if (status.composer === "empty" && (!reply || reply === before.reply?.trim() || header))
    return "empty";
  return "unknown";
}

export async function readResult(
  handle,
  packet,
  kind,
  signal,
  before,
  isCurrent,
  progress,
  expiresAt,
  receiveOnly = false,
) {
  const parse = kind === "review" ? parseReview : parseFinal;
  const start = Date.now();
  const deadline = start + ANSWER_TIMEOUT;
  const baseline = before.reply?.trim();
  let previous = "";
  let since = 0;
  let received = receiveOnly;
  let fallbackAt = start + 12000;
  let pendingSince;
  let manual = false;
  let lastStatus;
  while (Date.now() < (expiresAt?.() || deadline)) {
    await pause(900, signal);
    if (!isCurrent()) throw failure("closedChat");
    const status = await readStatus(handle, signal, packet.prompt);
    signal.throwIfAborted();
    if (!isCurrent()) throw failure("closedChat");
    if (status.conversation && before.conversation && status.conversation !== before.conversation)
      throw failure("changedChat");
    lastStatus = submissionState(status, before, packet);
    if (!received && lastStatus === "received") {
      received = true;
      progress("waiting");
    }
    if (status.busy) {
      since = Date.now();
      continue;
    }
    if (!received && lastStatus === "pending") {
      pendingSince ??= Date.now();
      if (!manual && Date.now() - pendingSince >= 6500) {
        manual = true;
        progress("manualSend");
      }
      if (!expiresAt && Date.now() - pendingSince >= 150000) throw failure("notSubmitted");
    } else pendingSince = undefined;
    let raw = status.reply?.trim();
    // 对缺少可读 DOM 的站点使用原有提取器复核，避免每次轮询都触发复制。
    if ((!raw || raw === baseline) && Date.now() >= fallbackAt && handle.extractLatestReply) {
      fallbackAt = Date.now() + 12000;
      const copy = await handle.extractLatestReply(signal).catch(() => null);
      if (copy?.ok) raw = copy.text.trim();
    }
    signal.throwIfAborted();
    const header = raw && receiptHeader.exec(raw);
    const stale = header && header[1].toUpperCase() !== packet.token;
    if (
      !raw ||
      raw === baseline ||
      stale ||
      (receiveOnly && !raw.toUpperCase().includes(packet.token))
    ) {
      // 无法读取用户气泡的平台需要给慢回复留下时间，绝不靠消失的卡片提前计票。
      if (
        !expiresAt &&
        !received &&
        lastStatus === "empty" &&
        Date.now() - start >= 45000 &&
        !status.error
      )
        throw failure("notConfirmed");
      continue;
    }
    if (raw !== previous) {
      previous = raw;
      since = Date.now();
      continue;
    }
    const stable = Date.now() - since;
    if (stable < 1400) continue;
    const result = parse(raw, packet);
    const upper = raw.toUpperCase();
    const hasEnd =
      upper.includes("END " + kind.toUpperCase() + " " + packet.token) ||
      upper.includes("INCOMPLETE " + packet.token);
    if (result.ok) return { ...result, raw };
    // 手动模式下，回复缺结尾时继续读取；明确的完整或拒绝回执仍立即显示。
    if (hasEnd || (expiresAt?.() !== Infinity && stable >= 15000)) {
      if (
        ["format", "token", "end", "rank", "coverage"].includes(result.errorCode) &&
        status.reply &&
        handle.extractLatestReply
      ) {
        const copy = await handle.extractLatestReply(signal).catch(() => null);
        signal.throwIfAborted();
        if (copy?.ok && copy.text.trim() !== raw) {
          const verified = parse(copy.text, packet);
          if (verified.ok) return { ...verified, raw: copy.text };
        }
      }
      return { ...result, raw };
    }
  }
  return { ok: false, errorCode: received ? "timeout" : "notConfirmed", raw: previous };
}

export function createDelivery(registry, status) {
  // 每个页面的编辑器和文件控件独立。跨站同时上传，只有同一窗口的重复操作需要排队。
  const queues = new WeakMap();
  return async ({
    instanceId,
    candidate,
    kind,
    packet,
    signal,
    progress,
    retryOf,
    receiveOnly,
    expiresAt,
  }) => {
    if (instanceId !== candidate.id) throw failure("closedChat");
    const handle = await waitForPage(instanceId, signal, registry, status);
    const isCurrent = () => registry.get(instanceId) === handle && handle.appId === candidate.appId;
    if (receiveOnly) {
      progress("waiting");
      return readResult(
        handle,
        packet,
        kind,
        signal,
        { conversation: candidate.conversation },
        isCurrent,
        progress,
        expiresAt,
        true,
      );
    }
    if (!queues.has(handle)) queues.set(handle, createSerialQueue());
    const submit = queues.get(handle);
    progress("queued");
    const before = await submit(async () => {
      signal.throwIfAborted();
      if (!isCurrent()) throw failure("closedChat");
      if (status.get(instanceId).gate) throw failure("login");
      let previous = await readStatus(handle, signal);
      if (previous?.error || previous?.busy === undefined) {
        await pause(1000, signal);
        previous = await readStatus(handle, signal);
      }
      if (
        candidate.conversation &&
        previous?.conversation &&
        candidate.conversation !== previous.conversation
      )
        throw failure("changedChat");
      // 读取旧答不明确不应阻碍用户已在面板上核对的手动材料。必须能核实同一聊天页。
      if (
        typeof previous?.busy !== "boolean" ||
        (previous.error &&
          (!previous.conversation || !["ambiguous", "tooLarge"].includes(previous.error)))
      )
        throw failure("unavailable");
      if (previous.busy) throw failure("generating");
      const files = await serializeFiles([
        new File([packet.content], packet.filename, { type: "text/plain" }),
      ]);
      signal.throwIfAborted();
      if (!files[0]?.buffer.byteLength) throw failure("attachment");
      if (!isCurrent()) throw failure("closedChat");
      progress("uploading");
      await sendOnce(handle, packet, files, previous, signal, progress, retryOf);
      return previous;
    });
    return readResult(handle, packet, kind, signal, before, isCurrent, progress, expiresAt);
  };
}
