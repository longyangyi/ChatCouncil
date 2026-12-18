// 按平台选择发送方式。已找到专用按钮后，如果该按钮消失，不再盲点其他按钮。

import { isMac } from "../shared/environment.js";
import {
  isVisible,
  isDisabled,
  normalizeText,
  composerRegion,
  buildSelector,
  OperationError,
  EDITOR_ERRORS,
  requireControl,
} from "./dom.js";
import { waitFor, throwIfAborted } from "./async.js";

function clickControl(element, beforeClick) {
  const options = {
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  try {
    element.dispatchEvent(
      new PointerEvent("pointerdown", {
        ...options,
        pointerType: "mouse",
        isPrimary: true,
      }),
    );
  } catch {}
  element.dispatchEvent(new MouseEvent("mousedown", options));
  try {
    element.dispatchEvent(
      new PointerEvent("pointerup", {
        ...options,
        pointerType: "mouse",
        isPrimary: true,
      }),
    );
  } catch {}
  element.dispatchEvent(new MouseEvent("mouseup", options));
  beforeClick?.();
  element.click();
}

function pressEnter(element, modified, beforeKeyDown) {
  element.focus();
  beforeKeyDown?.();
  const options = {
    key: "Enter",
    code: "Enter",
    which: 13,
    keyCode: 13,
    bubbles: true,
    cancelable: true,
    composed: true,
    ctrlKey: modified && !isMac,
    metaKey: modified && isMac,
  };
  for (const eventType of ["keydown", "keypress", "keyup"]) {
    element.dispatchEvent(new KeyboardEvent(eventType, options));
  }
}

async function triggerSend({
  input,
  configuredButton,
  discoveredButton,
  preferred,
  buttonWaitTimeout = 0,
  isButtonReady = (control) => !isDisabled(control),
  beforeDispatch,
  onDispatch,
  directClick = false,
  signal,
}) {
  throwIfAborted(signal);
  if (preferred && !["click", "enter", "ctrlEnter"].includes(preferred)) {
    throw Error(`Unknown send method: ${preferred}`);
  }
  const useKeyboard = preferred === "enter" || preferred === "ctrlEnter";
  const resolveButton = configuredButton ?? discoveredButton;
  let button = useKeyboard ? null : (resolveButton?.() ?? null);
  const method = preferred ?? (configuredButton || button ? "click" : "enter");
  if (method === "click") {
    let waitMs = 0;
    if (button && !isButtonReady(button) && buttonWaitTimeout > 0) {
      const startedAt = Date.now();
      button =
        (await waitFor(
          () => {
            const candidate = resolveButton?.();
            return candidate?.isConnected && isVisible(candidate) && isButtonReady(candidate)
              ? candidate
              : null;
          },
          {
            timeout: buttonWaitTimeout,
            signal,
          },
        )) ??
        resolveButton?.() ??
        null;
      waitMs = Date.now() - startedAt;
    }
    throwIfAborted(signal);
    const target = requireControl(button, "Send button", {
      missing: "button_not_found",
      unavailable: "button_disabled",
    });
    if (!isButtonReady(target)) {
      throw new OperationError("Send button prerequisite is not satisfied", "button_disabled");
    }
    const source = configuredButton ? "configured" : "auto";
    const buttonSelector = buildSelector(target);
    beforeDispatch?.();
    const confirmClick = () => {
      // pointerdown 或 mouseup 可能触发重渲染。只在最终点击前发一次提交意图。
      throwIfAborted(signal);
      beforeDispatch?.();
      if (onDispatch && (!target.isConnected || !isButtonReady(target))) {
        throw new OperationError("Send button changed before dispatch", "button_disabled");
      }
      onDispatch?.();
    };
    if (directClick) {
      // Angular 在 pointerdown 到 click 之间可能替换控件。激活已核验的原生按钮一次，不合成两套手势。
      confirmClick();
      target.click();
    } else clickControl(target, confirmClick);
    return {
      status: "executed",
      method: `click:${source}`,
      target: buttonSelector,
      buttonSource: source,
      buttonWaitMs: waitMs,
    };
  }
  throwIfAborted(signal);
  const composer = requireControl(input, "Composer", EDITOR_ERRORS);
  const selector = buildSelector(composer);
  pressEnter(composer, method === "ctrlEnter", () => {
    throwIfAborted(signal);
    beforeDispatch?.();
    if (onDispatch) {
      requireControl(composer, "Composer", EDITOR_ERRORS);
      onDispatch();
    }
  });
  return {
    status: "executed",
    method,
    target: selector,
    buttonSource: "none",
  };
}

const SEND_SELECTORS = {
  chatglm: ".chat-sender button.send-button,.enter-icon-container",
  deepseek: ".ds-button--primary",
  minimax: '[data-testid="send-button"]',
  yiyan: "#ci-submit-button-ai",
};

// 在评审所在的原会话中，删除附件、新建对话等按钮也可能使用通用的主按钮样式。
// 这里只接受有明确“发送”语义的唯一按钮，绝不根据图标位置或配色猜测。
export function reviewSendButton(input, fallback) {
  const root =
    input.closest(
      '[data-chat-input-shell],[data-testid="chat_input"],.guidance-input-content,form',
    ) ?? composerRegion(input);
  const candidates = new Set(root.querySelectorAll('button,[role="button"],input[type=submit]'));
  if (fallback && (root.contains(fallback) || root.parentElement?.contains(fallback)))
    candidates.add(fallback);
  const matches = [...candidates].filter((control) => {
    if (
      !isVisible(control) ||
      control.closest(
        "nav,aside,article,[role=menu],[data-attachment],[data-file-name],[data-message-author-role],[data-role=user],[data-role=assistant]",
      )
    )
      return false;
    const labels = [control.getAttribute("aria-label"), control.title, control.textContent]
      .filter(Boolean)
      .map(normalizeText);
    const marker = control.getAttribute("data-testid") ?? "";
    const description = [marker, ...labels, control.id, control.className].join(" ");
    if (
      /删除|移除|清空|重置|新建|新对话|上传|重新生成|重试|停止|取消|验证码|登录|(?:^|[\s_-])(?:remove|delete|reset|clear|cancel|upload|stop|new-chat|retry|regenerate|login)(?:[\s_-]|$)/i.test(
        description,
      )
    )
      return false;
    return (
      control.getAttribute("data-session-switch-target") === "send-query" ||
      /^(?:chat[-_]input[-_])?send(?:[-_](?:message|msg))?[-_](?:button|btn)$/i.test(marker) ||
      labels.some((label) =>
        /^(?:发送(?:消息|提问)?|send(?: message)?)(?:\s*[(（].*?[)）])?$/i.test(label),
      )
    );
  });
  return matches.length === 1 ? matches[0] : null;
}

function findProfileButton(profile, input) {
  let region = composerRegion(input);
  while (
    region &&
    region !== document.body &&
    region.getBoundingClientRect().height <= innerHeight * 0.75
  ) {
    const matches = [...region.querySelectorAll(SEND_SELECTORS[profile])].filter(
      (element) =>
        element instanceof HTMLElement &&
        isVisible(element) &&
        !element.contains(input) &&
        !input.contains(element),
    );
    const candidates = [...new Set(matches)];
    if (candidates.length) {
      return {
        target: candidates.length === 1 ? candidates[0] : null,
        found: true,
      };
    }
    region = region.parentElement;
  }
  return {
    target: null,
    found: false,
  };
}

function isSendReady(button, profile) {
  if (button.matches(".send-button--stop,.stop-button,[data-generating=true],[data-action=stop]"))
    return false;
  if (!isVisible(button) || isDisabled(button)) {
    return false;
  }
  if (profile) {
    const status =
      button.getAttribute("data-upload-status") ??
      button.getAttribute("data-status") ??
      button.getAttribute("data-state");
    if (
      status &&
      !/^(ready|enabled|complete|completed|success|succeeded|open|closed)$/i.test(status)
    ) {
      return false;
    }
  }
  if (profile === "chatglm" && button.classList.contains("disable")) {
    return false;
  }
  if (profile === "minimax") {
    const label = normalizeText(
      button.getAttribute("aria-label") ?? button.getAttribute("title") ?? button.textContent ?? "",
    );
    return /^(发送消息|发送|send message|send)$/i.test(label);
  }
  return profile === "yiyan" && button.id === "ci-submit-button-ai"
    ? button.classList.contains("ci-submit-button-ai-active") ||
        button.getAttribute("aria-disabled") === "false" ||
        /^(ready|enabled)$/i.test(button.getAttribute("data-state") ?? "")
    : true;
}

function createProfileButtonResolver(profile, getInput, fallback) {
  const initial = findProfileButton(profile, getInput());
  let candidate = initial.target;
  let hasMatched = initial.found;
  return () => {
    const current = findProfileButton(profile, getInput());
    return current.found
      ? ((hasMatched = true), current.target && (candidate = current.target), current.target)
      : candidate?.isConnected &&
          isVisible(candidate) &&
          composerRegion(getInput()).contains(candidate)
        ? candidate
        : hasMatched
          ? null
          : fallback();
  };
}

export { clickControl, triggerSend, isSendReady, createProfileButtonResolver };
