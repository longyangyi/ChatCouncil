// 向页面主世界请求分发附件事件。每个请求只确认一次，超时后不重复上传。

import { createId, ATTACH_METHODS } from "../shared/environment.js";
import { HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import {
  FILE_TOKEN_ATTRIBUTE as FILE_TARGET_ATTR,
  APPLY_FILES_EVENT as APPLY_FILES,
} from "../shared/frame-bridge.js";
import { isDisabled, buildSelector, OperationError, requireControl } from "./dom.js";
import { throwIfAborted, delay } from "./async.js";
import { attachmentActivity } from "./required-attachments.js";
import { editorText } from "./editor.js";

const FILE_ACK_TIMEOUT_MS = 2000;

function blockFileDialog() {
  const preventDialog = (event) => {
    const target = event.composedPath()[0] ?? event.target;
    if (target instanceof HTMLInputElement && target.type === "file") {
      event.preventDefault();
    }
  };
  window.addEventListener("click", preventDialog, true);
  return () => window.removeEventListener("click", preventDialog, true);
}

function sendFilesToMainWorld(method, target, files, signal, deadline) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const token = `sch${createId()}`;
    let done = false;
    const finish = (error) => {
      if (!done) {
        done = true;
        window.clearTimeout(timer);
        window.removeEventListener("message", onResult);
        signal?.removeEventListener("abort", onAbort);
        target.removeAttribute(FILE_TARGET_ATTR);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }
    };
    const onAbort = () => finish(new DOMException("Page agent was disposed", "AbortError"));
    const onResult = (event) => {
      const data = event.data;
      if (
        event.source === window &&
        data?.source === HUB_SOURCE &&
        data.type === "sch:applyFilesResult" &&
        data.token === token
      ) {
        finish(data.ok ? undefined : Error("File operation could not be dispatched"));
      }
    };
    const timer = window.setTimeout(
      () => finish(Error("File bridge acknowledgement timed out; operation was not retried")),
      FILE_ACK_TIMEOUT_MS,
    );
    window.addEventListener("message", onResult);
    signal?.addEventListener("abort", onAbort, {
      once: true,
    });
    target.setAttribute(FILE_TARGET_ATTR, token);
    const message = {
      source: HUB_SOURCE,
      type: APPLY_FILES,
      token,
      method,
      files,
      expiresAt: Math.min(Date.now() + FILE_ACK_TIMEOUT_MS, deadline ?? 1 / 0),
    };
    try {
      window.postMessage(message, "*");
    } catch (error) {
      finish(error instanceof Error ? error : Error(String(error)));
    }
  });
}

async function attachFiles({ input, files, fileInput, preferred, signal, deadline }) {
  throwIfAborted(signal);
  const method = preferred ?? "paste";
  if (!ATTACH_METHODS.includes(method)) {
    throw Error(`Unknown attach method: ${method}`);
  }
  if (!files.length) {
    throw new OperationError("No files provided");
  }
  let target;
  if (method === "input") {
    if (
      !fileInput ||
      fileInput.type !== "file" ||
      !fileInput.isConnected ||
      isDisabled(fileInput, {
        ignorePointerEvents: true,
      })
    ) {
      throw new OperationError("File input is missing or disabled");
    }
    if (files.length > 1 && !fileInput.multiple) {
      throw new OperationError("File input does not allow multiple files");
    }
    target = fileInput;
  } else {
    target = requireControl(input, "Attachment target", {
      missing: "upload_input_missing",
      unavailable: "upload_input_missing",
    });
  }
  const selector = buildSelector(target);
  await sendFilesToMainWorld(method, target, files, signal, deadline);
  return {
    status: "executed",
    method,
    target: selector,
  };
}

export { blockFileDialog, attachFiles };

export function draftText(input) {
  return editorText(input)
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b\ufeff]/g, "")
    .trim();
}

// 只在默认事件未被页面接收，且观察期内没有任何上传迹象时，才允许换一种方式。
// 页面已接管事件、出现进度、文件卡片或文本变化、主世界未回执时，均不能重复上传。
export async function attachReviewFiles(options, monitor, getInput, getButton) {
  const { fileInput, signal, deadline } = options;
  const first =
    options.preferred === "input" && !fileInput
      ? "paste"
      : (options.preferred ?? (fileInput ? "input" : "paste"));
  const original = draftText(options.input);
  const dispatch = (preferred) => attachFiles({ ...options, preferred, input: getInput() });
  if (first === "input") return dispatch(first);
  const previous = new Set(attachmentActivity(options.input));
  const button = getButton();
  const disabled = button && isDisabled(button);
  let received;
  const observe = (event) => {
    if (event.target === options.input || options.input.contains(event.target)) received = event;
  };
  window.addEventListener(first, observe, true);
  let result;
  try {
    result = await dispatch(first);
  } finally {
    window.removeEventListener(first, observe, true);
  }
  if (!received || received.defaultPrevented) return result;
  for (let i = 0; i < 12; i++) {
    if ((deadline ?? Infinity) - Date.now() < 1200 || monitor.seen()) return result;
    if (getInput() !== options.input || draftText(options.input) !== original) return result;
    if (button && (getButton() !== button || isDisabled(button) !== disabled)) return result;
    if (attachmentActivity(options.input).some((node) => !previous.has(node))) return result;
    if (i < 11) await delay(200, signal);
  }
  const fallback = fileInput ? "input" : first === "paste" ? "drop" : "paste";
  return { ...(await dispatch(fallback)), fallbackFrom: first };
}
