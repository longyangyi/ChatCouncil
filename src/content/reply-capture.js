// 调用平台复制按钮时短暂收集其写入的文本。只接受单一一致的结果，结束或取消时恢复原有方法。

import { isHubMessage, HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import { REPLY_CAPTURE_TIMEOUT_MS as COPY_TIMEOUT_MS } from "../shared/reply-validation.js";
import {
  REPLY_COPY_TOKEN_ATTRIBUTE as COPY_TARGET_ATTR,
  REPLY_COPY_RESULT_EVENT as COPY_RESULT,
} from "../shared/reply-events.js";

const COPY_SETTLE_MS = 100;
const EMPTY_SETTLE_MS = 300;

function installReplyCapture() {
  let cancel;
  let activeToken;
  const onMessage = async (event) => {
    if (event.source !== window || !isHubMessage(event.data)) {
      return;
    }
    const message = event.data;
    if (message.type === "sch:replyCopyCancel" && message.token === activeToken) {
      cancel?.();
      return;
    }
    if (
      message.type !== "sch:replyCopy" ||
      typeof message.token != "string" ||
      !/^[\w-]{1,80}$/.test(message.token) ||
      typeof message.expiresAt != "number" ||
      !Number.isFinite(message.expiresAt) ||
      message.expiresAt <= Date.now() ||
      message.expiresAt > Date.now() + 6000 ||
      cancel
    ) {
      return;
    }
    const token = message.token;
    const expiresAt = message.expiresAt;
    const button = document.querySelector(`[${COPY_TARGET_ATTR}="${token}"]`);
    if (
      !button ||
      button.closest('pre,code,[hidden],[inert],[aria-hidden="true"]') ||
      button.matches(':disabled,[aria-disabled="true"]')
    ) {
      return;
    }
    button.removeAttribute(COPY_TARGET_ATTR);
    const clipboard = navigator.clipboard;
    const originalWriteText = clipboard?.writeText;
    const writeTextDescriptor =
      clipboard && Object.getOwnPropertyDescriptor(clipboard, "writeText");
    const originalWrite = clipboard?.write;
    const writeDescriptor = clipboard && Object.getOwnPropertyDescriptor(clipboard, "write");
    const originalExec = document.execCommand;
    const execDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
    const body = document.body;
    const existingChildren = new Set(body?.children);
    const existingTextareas = new Set(document.querySelectorAll("textarea"));
    let attemptedCopy = false;
    let pendingSelection = "";
    let fallbackText = "";
    let conflictingFallback = false;
    const writes = [];
    let pendingWrites = 0;
    let scheduleFinish;
    let invalid = false;
    let active = true;
    let clicking = true;
    let cancelled = false;
    let resolveCancel;
    const cancellation = new Promise((resolve) => {
      resolveCancel = resolve;
    });
    activeToken = token;
    cancel = () => {
      cancelled = true;
      resolveCancel();
    };
    const capture = (text) => {
      if (active) {
        if (
          writes.length >= 8 ||
          typeof text != "string" ||
          !text.trim() ||
          text.length > 1000000
        ) {
          invalid = true;
        } else {
          writes.push(Promise.resolve(text));
        }
        scheduleFinish?.();
      }
    };
    let clickCopy;
    let copyEvents = 0;
    let clickSelection = "";
    const isTemporary = (node) => {
      while (node && node.parentNode !== body) {
        node = node.parentNode;
      }
      return node instanceof HTMLElement && !existingChildren.has(node) && !node.contains(button);
    };
    const readSelection = () => {
      const selection = document.getSelection();
      if (!body || !selection || selection.rangeCount !== 1 || selection.isCollapsed) {
        return "";
      }
      const range = selection.getRangeAt(0);
      let ancestor = range.commonAncestorContainer;
      if (ancestor === body && range.startContainer === body && range.endContainer === body) {
        if (range.endOffset !== range.startOffset + 1) {
          return "";
        }
        ancestor = body.childNodes[range.startOffset];
      }
      return isTemporary(ancestor) ? selection.toString() : "";
    };
    const findTextarea = () => {
      let match;
      for (const textarea of document.querySelectorAll("textarea")) {
        if (
          !existingTextareas.has(textarea) &&
          isTemporary(textarea) &&
          textarea.selectionStart === 0 &&
          textarea.selectionEnd === textarea.value.length &&
          textarea.value.trim()
        ) {
          if (match) {
            return;
          }
          match = textarea;
        }
      }
      return match;
    };
    const selectedInput = () => {
      const element = document.activeElement;
      if (element instanceof HTMLTextAreaElement) {
        if (existingTextareas.has(element)) {
          return "";
        }
      } else if (!(element instanceof HTMLInputElement)) {
        return "";
      }
      if (!isTemporary(element)) {
        return "";
      }
      const { selectionStart: start, selectionEnd: end } = element;
      return start !== null && end !== null && end > start ? element.value.slice(start, end) : "";
    };
    const onCopy = (copyEvent) => {
      if (!active) {
        return;
      }
      copyEvents++;
      const duringClick = clicking;
      const selection = copyEvent.isTrusted
        ? selectedInput() || readSelection() || pendingSelection
        : "";
      if (duringClick) {
        if (clickCopy) {
          invalid = true;
        }
        clickCopy = copyEvent;
        clickSelection = selection;
      } else {
        Promise.resolve().then(() => {
          if (!active) {
            return;
          }
          const text = copyEvent.clipboardData?.getData("text/plain");
          if (text) {
            capture(text);
          } else {
            if (!copyEvent.defaultPrevented && selection) {
              capture(selection);
            }
          }
        });
      }
    };
    const writeText = function (text) {
      return active
        ? (capture(text), Promise.resolve())
        : Reflect.apply(originalWriteText, clipboard, [text]);
    };
    const writeItems = function (items) {
      if (!active) {
        return Reflect.apply(originalWrite, clipboard, [items]);
      }
      try {
        if (writes.length >= 8 || items.length !== 1 || !items[0].types.includes("text/plain")) {
          invalid = true;
        } else {
          const content = items[0]
            .getType("text/plain")
            .then((blob) => blob.text())
            .catch(() => null);
          pendingWrites++;
          writes.push(
            content.finally(() => {
              pendingWrites--;
              scheduleFinish?.();
            }),
          );
        }
      } catch {
        invalid = true;
      }
      scheduleFinish?.();
      return Promise.resolve();
    };
    const execCommand = function (...args) {
      if (!active || this !== document || !/^copy$/i.test(args[0])) {
        return originalExec.apply(this, args);
      }
      attemptedCopy = true;
      const textarea = findTextarea();
      if (
        textarea?.id === "copy-to-clipboard" &&
        textarea.parentNode === body &&
        location.origin === "https://manus.im"
      ) {
        capture(textarea.value);
        return true;
      }
      const previousEvents = copyEvents;
      const selection = selectedInput() || readSelection() || textarea?.value || "";
      if (
        window.top !== window &&
        selection.trim() &&
        ((location.origin === "https://longcat.chat" &&
          button.matches(".operate-wrapper .operate-copy") &&
          button.closest(".v-chat-messge-view")?.querySelector(".assistant-message")) ||
          (location.origin === "https://bot.n.cn" &&
            button.matches('[data-biz="nami_ai"] .actionbar button[icon="copy"]')))
      ) {
        capture(selection);
        return true;
      }
      pendingSelection = selection;
      try {
        return originalExec.apply(this, args);
      } finally {
        pendingSelection = "";
        if (
          active &&
          copyEvents === previousEvents &&
          selection.trim() &&
          selection.length <= 1000000
        ) {
          if (fallbackText && fallbackText !== selection) {
            conflictingFallback = true;
          } else {
            fallbackText = selection;
          }
        }
        scheduleFinish?.();
      }
    };
    let patchedWriteText = false;
    let patchedWrite = false;
    let patchedExec = false;
    let timeout;
    let settleTimer;
    const restore = () => {
      active = false;
      scheduleFinish = undefined;
      clearTimeout(settleTimer);
      existingChildren.clear();
      existingTextareas.clear();
      if (timeout) {
        clearTimeout(timeout);
      }
      window.removeEventListener("copy", onCopy, true);
      try {
        if (patchedWriteText && clipboard.writeText === writeText) {
          if (writeTextDescriptor) {
            Object.defineProperty(clipboard, "writeText", writeTextDescriptor);
          } else {
            Reflect.deleteProperty(clipboard, "writeText");
          }
        }
      } catch {}
      try {
        if (patchedWrite && clipboard.write === writeItems) {
          if (writeDescriptor) {
            Object.defineProperty(clipboard, "write", writeDescriptor);
          } else {
            Reflect.deleteProperty(clipboard, "write");
          }
        }
      } catch {}
      try {
        if (patchedExec && document.execCommand === execCommand) {
          if (execDescriptor) {
            Object.defineProperty(document, "execCommand", execDescriptor);
          } else {
            Reflect.deleteProperty(document, "execCommand");
          }
        }
      } catch {}
    };
    let result = null;
    try {
      if (typeof originalWriteText == "function") {
        try {
          Object.defineProperty(clipboard, "writeText", {
            configurable: true,
            writable: true,
            value: writeText,
          });
          patchedWriteText = true;
        } catch {}
      }
      if (typeof originalWrite == "function") {
        try {
          Object.defineProperty(clipboard, "write", {
            configurable: true,
            writable: true,
            value: writeItems,
          });
          patchedWrite = true;
        } catch {}
      }
      if (typeof originalExec == "function") {
        try {
          Object.defineProperty(document, "execCommand", {
            configurable: true,
            writable: true,
            value: execCommand,
          });
          patchedExec = true;
        } catch {}
      }
      window.addEventListener("copy", onCopy, true);
      button.click();
      if (clickCopy) {
        const text = clickCopy.clipboardData?.getData("text/plain");
        if (text) {
          capture(text);
        } else {
          if (!clickCopy.defaultPrevented && clickSelection) {
            capture(clickSelection);
          }
        }
      }
      clicking = false;
      if (!invalid && !writes.length && !cancelled) {
        await Promise.race([
          new Promise((resolve) => {
            timeout = setTimeout(
              resolve,
              Math.min(COPY_TIMEOUT_MS, Math.max(0, expiresAt - Date.now() - 250)),
            );
            scheduleFinish = () => {
              clearTimeout(settleTimer);
              if (invalid) {
                return resolve();
              }
              if (!pendingWrites) {
                settleTimer = setTimeout(resolve, writes.length ? COPY_SETTLE_MS : EMPTY_SETTLE_MS);
              }
            };
            if (attemptedCopy) {
              scheduleFinish();
            }
          }),
          cancellation,
        ]);
      }
      restore();
      if (!invalid && !cancelled && !writes.length && !conflictingFallback) {
        result = fallbackText || null;
      }
      if (!invalid && !cancelled && writes.length) {
        const values = await Promise.race([
          Promise.all(writes),
          new Promise((resolve) => {
            timeout = setTimeout(() => resolve(null), Math.max(0, expiresAt - Date.now() - 25));
          }),
          cancellation.then(() => null),
        ]);
        if (
          values &&
          values.every(
            (value) => typeof value == "string" && !!value.trim() && value.length <= 1000000,
          ) &&
          new Set(values).size === 1
        ) {
          result = values[0];
        }
      }
    } catch {
      result = null;
    } finally {
      restore();
      writes.length = 0;
      fallbackText = "";
      activeToken = undefined;
      cancel = undefined;
    }
    if (!cancelled) {
      window.postMessage(
        {
          source: HUB_SOURCE,
          type: COPY_RESULT,
          token,
          text: result,
        },
        location.origin,
      );
    }
  };
  window.addEventListener("message", onMessage);
  const onHide = () => cancel?.();
  window.addEventListener("pagehide", onHide);
  return () => {
    cancel?.();
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("message", onMessage);
  };
}

export { installReplyCapture };
