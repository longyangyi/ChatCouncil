// 窗口间的请求应答。消息匹配包含窗口、来源、动作和请求编号，取消或超时后释放监听器。
import { isHubMessage, HUB_MESSAGE_SOURCE } from "./protocol.js";
import { createId, isExtensionOrigin, hasExtensionParent, delay } from "./environment.js";

function createDeadlineScope(deadline) {
  const controller = new AbortController();
  const abort = () => {
    clearTimeout(timer);
    controller.abort();
  };
  const remaining = deadline === undefined ? undefined : deadline - Date.now();
  const timer = remaining !== undefined && remaining > 0 ? setTimeout(abort, remaining) : undefined;
  if (remaining !== undefined && remaining <= 0) {
    abort();
  }
  return {
    signal: controller.signal,
    abort,
    close: () => clearTimeout(timer),
  };
}
export const FrameMessageError = class extends Error {
  kind;
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
};

function isFrameMessage(data) {
  if (!isHubMessage(data)) return false;
  const message = data;
  return (
    [`request`, `response`, `cancel`].includes(message.type ?? ``) &&
    typeof message.action == `string` &&
    typeof message.id == `string` &&
    (message.deadline === undefined ||
      (typeof message.deadline == `number` && Number.isFinite(message.deadline)))
  );
}

function requestWindow(
  target,
  action,
  data,
  timeoutMs,
  targetOrigin,
  checkOrigin,
  signal,
  onOrigin,
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException(`Platform page closed`, `AbortError`));
      return;
    }
    const id = createId();
    const cancel = () => {
      try {
        target.postMessage(
          {
            source: HUB_MESSAGE_SOURCE,
            type: `cancel`,
            action,
            id,
          },
          targetOrigin,
        );
      } catch {}
    };
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener(`message`, onMessage);
      signal?.removeEventListener(`abort`, onAbort);
    };
    const onAbort = () => {
      cancel();
      cleanup();
      reject(new DOMException(`Platform page closed`, `AbortError`));
    };
    const onMessage = (event) => {
      const response = event.data;
      if (
        event.source !== target ||
        (checkOrigin && !checkOrigin(event.origin)) ||
        !isFrameMessage(response) ||
        response.type !== `response` ||
        response.id !== id ||
        response.action !== action
      )
        return;
      cleanup();
      onOrigin?.(event.origin);
      if (response.error) {
        reject(new FrameMessageError(String(response.error), `remote`));
      } else {
        resolve(response.data);
      }
    };
    const timer = setTimeout(() => {
      cancel();
      cleanup();
      reject(
        new FrameMessageError(`[PostMessage] Timeout waiting for response: ${action}`, `timeout`),
      );
    }, timeoutMs);
    window.addEventListener(`message`, onMessage);
    signal?.addEventListener(`abort`, onAbort, {
      once: true,
    });
    try {
      target.postMessage(
        {
          source: HUB_MESSAGE_SOURCE,
          type: `request`,
          action,
          id,
          data,
          deadline: Date.now() + timeoutMs,
        },
        targetOrigin,
      );
    } catch (error) {
      cleanup();
      reject(
        new FrameMessageError(error instanceof Error ? error.message : String(error), `unbound`),
      );
    }
  });
}
const parentWindow = window.parent;
let parentOrigin;
const frameOrigins = new WeakMap();

export function bindFrameOrigin(frame, origin) {
  if (frame.contentWindow && /^https?:\/\//.test(origin)) {
    frameOrigins.set(frame.contentWindow, origin);
  }
}

export async function ensureFrameOrigin(frame, checkOrigin, timeoutMs = 1500) {
  const target = frame.contentWindow;
  if (!target) return false;
  if (frameOrigins.has(target)) return true;
  try {
    await requestWindow(
      target,
      `getLocationHref`,
      undefined,
      timeoutMs,
      `*`,
      (origin) => /^https?:\/\//.test(origin) && checkOrigin(origin),
      undefined,
      (origin) => frameOrigins.set(target, origin),
    );
  } catch {
    return false;
  }
  return frameOrigins.has(target);
}

export function unbindFrameOrigin(frame) {
  if (frame.contentWindow) {
    frameOrigins.delete(frame.contentWindow);
  }
}

export function getFrameOrigin(frame) {
  return frame.contentWindow ? frameOrigins.get(frame.contentWindow) : undefined;
}

export function requestParent(action, data, timeoutMs = 3000) {
  return requestWindow(
    parentWindow,
    action,
    data,
    timeoutMs,
    parentOrigin ?? `*`,
    (origin) => (parentOrigin ? origin === parentOrigin : isExtensionOrigin(origin)),
    undefined,
    (origin) => (parentOrigin = origin),
  );
}

export async function connectToParent(timeoutMs = 30000, expectedOrigin) {
  parentOrigin = expectedOrigin;
  if (hasExtensionParent()) {
    const origin = window.location.ancestorOrigins[0];
    if (expectedOrigin && origin !== expectedOrigin) {
      return false;
    }
    parentOrigin = origin;
    return true;
  }
  if (window.location.ancestorOrigins !== undefined || parentWindow === window) return false;
  const deadline = Date.now() + timeoutMs;
  let retry = 0;
  for (; Date.now() < deadline;) {
    try {
      const instanceId = await requestParent(
        `getInstanceId`,
        undefined,
        Math.min(3000, deadline - Date.now()),
      );
      if (typeof instanceId == `string` && instanceId) return true;
    } catch {}
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(250 * 2 ** retry++, 1500, remaining));
  }
  return false;
}

export function notifyParent(action, data) {
  try {
    parentWindow.postMessage(
      {
        source: HUB_MESSAGE_SOURCE,
        type: `request`,
        action,
        id: createId(),
        data,
      },
      parentOrigin ?? `*`,
    );
  } catch {}
}

export function requestFrame(frame, action, data, timeoutMs = 3000, signal) {
  if (!frame.contentWindow)
    return Promise.reject(
      new FrameMessageError(`[PostMessage] iframe contentWindow not available`, `unbound`),
    );
  const target = frame.contentWindow;
  const origin = frameOrigins.get(target);
  return origin
    ? requestWindow(
        target,
        action,
        data,
        timeoutMs,
        origin,
        (senderOrigin) => senderOrigin === origin && frameOrigins.get(target) === origin,
        signal,
      )
    : Promise.reject(
        new FrameMessageError(`[PostMessage] Platform communication is not ready`, `unbound`),
      );
}

export function registerFrameHandlers(handlers, acceptSource) {
  const pending = new Map();
  const onMessage = async (event) => {
    const request = event.data;
    if (
      !isFrameMessage(request) ||
      request.type === `response` ||
      !acceptSource(event.source, event) ||
      !event.source ||
      !(`postMessage` in event.source) ||
      event.origin === `null` ||
      !Object.hasOwn(handlers, request.action)
    )
      return;
    const sender = event.source;
    if (request.type === `cancel`) {
      const task = pending.get(request.id);
      if (
        task?.source === sender &&
        task.origin === event.origin &&
        task.action === request.action
      ) {
        task.scope.abort();
      }
      return;
    }
    if (pending.has(request.id)) return;
    const scope = createDeadlineScope(request.deadline);
    if (scope.signal.aborted) return;
    pending.set(request.id, {
      source: sender,
      origin: event.origin,
      action: request.action,
      scope,
    });
    const response = {
      source: HUB_MESSAGE_SOURCE,
      type: `response`,
      action: request.action,
      id: request.id,
    };
    try {
      const result = await handlers[request.action](request.data, {
        signal: scope.signal,
        deadline: request.deadline,
      });
      if (!scope.signal.aborted) {
        sender.postMessage(
          {
            ...response,
            data: result,
          },
          event.origin,
        );
      }
    } catch (error) {
      if (!scope.signal.aborted) {
        sender.postMessage(
          {
            ...response,
            error: error instanceof Error ? error.message : String(error),
          },
          event.origin,
        );
      }
    } finally {
      scope.close();
      pending.delete(request.id);
    }
  };
  window.addEventListener(`message`, onMessage);
  return () => {
    window.removeEventListener(`message`, onMessage);
    for (let { scope } of pending.values()) {
      scope.abort();
      scope.close();
    }
    pending.clear();
  };
}
