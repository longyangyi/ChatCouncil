// 先尝试平台自己的复制操作，必要时回退到 DOM。异步读取期间页面或回答发生变化则丢弃结果。

import { isHubMessage, HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import {
  isReplyExtractionConfig as isReplyConfig,
  REPLY_COPY_TIMEOUT_MS as REPLY_TIMEOUT_MS,
} from "../shared/reply-validation.js";
import {
  REPLY_COPY_TOKEN_ATTRIBUTE as COPY_TARGET_ATTR,
  REPLY_COPY_CANCEL_EVENT as CANCEL_COPY,
  REPLY_COPY_EVENT as COPY_REPLY,
} from "../shared/reply-events.js";
import { waitFor } from "./async.js";

const DEFAULT_ANSWERS = [
  '[data-message-author-role="assistant"]',
  '[data-message-role="assistant"]',
  '[data-role="assistant"]',
  '[data-role="model"]',
  '[data-testid="assistant-message"]',
  "model-response",
  "assistant-message",
].join(",");
const OMIT_FROM_REPLY =
  'button,[role="button"],nav,aside,header,footer,script,style,textarea,input,[contenteditable="true"],[hidden],[inert],.sr-only,[data-role="reasoning"],model-thoughts,message-actions';
const EXCLUDED_ANSWER_CONTEXT =
  'nav,aside,header,footer,pre,code,textarea,input,[contenteditable="true"],[role="dialog"],[role="navigation"]';
const COPY_BUTTONS = [
  '[data-testid="copy-turn-action-button"]',
  '[data-testid="message_action_copy"]',
  '[data-testid="message-actions"] [data-testid="message-copy-button"] [role="button"]',
  "message-actions copy-button button",
].join(",");
const BUTTONS = 'button,[role="button"]';
const COPY_ICONS = 'svg[data-icon="copy"],svg[name="Copy"],svg.lucide-copy,svg.octicon-copy';
const CODE_BLOCKS = 'pre,code,[data-testid="code-block-copy"]';
const MENU_TIMEOUT_MS = 400;
const COPIED_ICONS = [
  '[data-testid="response-footer-actions"] button use[href="#icon-xs-check"]',
  '[data-testid="response-footer-actions"] button use[href="#icon-sm-check"]',
  '[class~="group/message-actions"] div > svg.lucide-check',
  ':scope > .turn-action-controls button svg path[d^="M12.8961 3.64101"]',
  '[role="button"]:not(.ds-assistant-message-main-content [role="button"]) .ds-cross-fade svg path[d^="M15.0498 3.92579"]',
  '[data-testid="menu-btn-copy"][data-show-ext*="answer_menu"] .cos-icon-check-circle-fill',
].join(",");
const COPY_RESET_MS = 2500;
const lastCopyAt = new WeakMap();
const COPY_LABEL = /^(copy response|copy answer|copy message|复制回答|复制回复|复制全文)$/i;

function isRendered(element, allowTransparent = false) {
  if (
    !(element instanceof HTMLElement) ||
    !element.isConnected ||
    element.closest('[hidden],[aria-hidden="true"],[inert]')
  ) {
    return false;
  }
  for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      (!allowTransparent && Number(style.opacity) === 0)
    ) {
      return false;
    }
  }
  return element.getClientRects().length > 0;
}

function latestVisibleAnswer(selector) {
  const visible = Array.from(document.querySelectorAll(selector)).filter(
    (element) => isRendered(element) && !element.closest(EXCLUDED_ANSWER_CONTEXT),
  );
  const answers = visible.filter(
    (element) => !visible.some((other) => other !== element && other.contains(element)),
  );
  return answers.length
    ? new Set(
        answers.map((answer) => answer.closest('main,[role="main"],[role="log"]') ?? document.body),
      ).size === 1
      ? {
          answer: answers.at(-1),
        }
      : {
          error: "ambiguous",
        }
    : {
        error: "notFound",
      };
}

// Gemini 的 Angular 宿主元素有时是 display:contents，自身没有矩形，但正文仍在显示。
// 必须先选最后一个问答轮次，再找其中的答案，否则刚发出追问时容易退回上一条回复。
const GEMINI_QUESTION =
  "user-query, user-query-content, .conversation-container .query-text, .chat-history .query-text";
const GEMINI_HIDDEN =
  '[hidden], [inert], [aria-hidden="true"], nav, aside, header, footer, pre, code, [role="dialog"], [role="navigation"], [contenteditable="true"], .cdk-visually-hidden, model-thoughts, thinking-overlay, .thoughts-content, .thoughts-container, .thinking-content, .reasoning-content, .response-footer, message-actions, .file-preview-container';

function geminiVisible(node) {
  if (node.closest(GEMINI_HIDDEN)) return false;
  if (isRendered(node)) return true;
  return (
    getComputedStyle(node).display === "contents" &&
    [...node.querySelectorAll("*")].some((child) => isRendered(child))
  );
}

function geminiTurn(profile) {
  const history =
    document.querySelector(
      'infinite-scroller.chat-history, [data-test-id="chat-history-container"], #chat-history',
    ) ?? document;
  const nodes = history.querySelectorAll(GEMINI_QUESTION + "," + profile.answerSelector);
  let user;
  let answer;
  let turn;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (!geminiVisible(node)) continue;
    const row = node.closest(".conversation-container");
    if (turn && turn !== row) break;
    turn = row;
    if (node.matches(GEMINI_QUESTION)) {
      const query = node.closest("user-query") ?? node;
      user = [...query.querySelectorAll(".query-text")].find(geminiVisible) ?? query;
      break;
    }
    if (node.closest("user-query, user-query-content")) continue;
    const response =
      node.closest("model-response") ??
      node.closest(".response-content") ??
      node.closest("model-response-content") ??
      node.closest(".model-response-text") ??
      node;
    if (answer && answer !== response) {
      if (row) return { error: "ambiguous" };
      break;
    }
    answer = response;
  }
  // 兼容仍使用 data-message-author-role 的页面；只要已出现新的提问便不再查上一轮。
  if (!user && !answer) return null;
  return { gemini: true, user, answer, ...(!answer && { error: "notFound" }) };
}

// 同一题可能有多个草稿，也可能在同一条回答中交替出现多个 Markdown、代码区。
// 限定当前展示的版本，取能包含完整正文的最窄容器，避免截掉第二段。
function geminiBody(answer) {
  const presented = [...answer.querySelectorAll(".presented-response-container")].filter(
    geminiVisible,
  );
  if (presented.length > 1) return { error: "ambiguous" };
  const root = presented[0] ?? answer;
  const parts = [
    ...root.querySelectorAll("message-content, .markdown-main-panel, code-block"),
  ].filter(geminiVisible);
  for (const selector of [
    "message-content .markdown-main-panel",
    "message-content .markdown",
    "message-content",
    ".markdown-main-panel",
    ".model-response-text",
    "model-response-content",
    ".response-content",
  ]) {
    const candidates = [...root.querySelectorAll(selector)].filter(geminiVisible);
    if (candidates.length !== 1) continue;
    const content = candidates[0];
    if (parts.every((node) => content.contains(node) || node.contains(content))) return { content };
  }
  return { content: root };
}

const isGemini = (profile) => profile?.answerSelector?.includes("model-response");

// 元宝允许一条消息同时包含文件卡片与文本，附件外层也能标识新的提问。
export const YUANBAO_USER = [
  ".agent-chat__list__item--human",
  ".agent-chat__list__item--user",
  ".agent-chat__bubble--human",
  ".agent-chat__bubble--user",
  ".agent-chat__conv--human",
].join(",");

function resolveAnswer(profile) {
  if (isGemini(profile)) {
    const current = geminiTurn(profile);
    if (current) return current;
    // 专用节点被排除后，仅允许退回带有明确角色的节点，不重选思考区里的 message-content。
    return latestVisibleAnswer(DEFAULT_ANSWERS);
  }
  let result = latestVisibleAnswer(profile?.answerSelector ?? DEFAULT_ANSWERS);
  if (profile?.answerSelector && result.error === "notFound") {
    const fallback = latestVisibleAnswer(DEFAULT_ANSWERS);
    if (fallback.answer) result = { ...fallback, fallback: true };
  }
  if (result.answer && profile?.answerSelector?.includes("agent-chat__bubble--ai")) {
    // 刚上传附件时，新问题可能只有文件卡片。此时复制兜底也不能退回上一轮。
    const user = latestVisibleAnswer(YUANBAO_USER);
    if (user.error === "ambiguous") return user;
    if (
      user.answer &&
      !result.answer.contains(user.answer) &&
      (result.answer.compareDocumentPosition(user.answer) & Node.DOCUMENT_POSITION_FOLLOWING)
    ) return { error: "notFound" };
  }
  return result;
}

function isCopilotAnswer(answer) {
  return location.origin === "https://copilot.com" && answer.matches(".fai-CopilotMessage");
}

function extractDomReply(answer, profile, preserveLines = false) {
  const candidates = profile?.contentSelector
    ? Array.from(answer.querySelectorAll(profile.contentSelector)).filter((element) =>
        isRendered(element),
      )
    : [answer];
  if (candidates.length !== 1) {
    return {
      ok: false,
      error: candidates.length ? "ambiguous" : "notFound",
    };
  }
  let content = candidates[0];
  if (isGemini(profile)) {
    const body = geminiBody(content);
    if (body.error) return { ok: false, error: body.error };
    content = body.content;
    preserveLines = true;
  }
  if (content.querySelector(".monaco-editor")) {
    return {
      ok: false,
      error: "unavailable",
    };
  }
  const copilot = isCopilotAnswer(answer);
  if (copilot && !content.matches('[data-testid="markdown-reply"]')) {
    return {
      ok: false,
      error: "unavailable",
    };
  }
  const text = serializeAnswer(content, profile?.excludeSelector, copilot, preserveLines);
  return text === null
    ? {
        ok: false,
        error: "unavailable",
      }
    : text.length > 1000000
      ? {
          ok: false,
          error: "tooLarge",
        }
      : text.trim()
        ? {
            ok: true,
            text,
            source: "dom",
          }
        : {
            ok: false,
            error: "notFound",
          };
}

function serializeAnswer(content, excludeSelector, copilot = false, preserveLines = false) {
  const omit = [
    OMIT_FROM_REPLY,
    content.matches('[data-scope-id="turn"][data-dvz-sf="aio"] [data-container-id="main-col"]')
      ? '[aria-hidden="true"]:not(div[data-bfc][ahbak="true"])'
      : '[aria-hidden="true"]',
  ].join(",");
  if (content.matches(omit) || (excludeSelector && content.matches(excludeSelector))) {
    return "";
  }
  const clone = content.cloneNode(true);
  const codeBlocks = new Map();
  if (copilot) {
    for (const label of clone.querySelectorAll('[data-testid="one-copilot-code-identity"]')) {
      const group = label.closest('[role="group"]');
      const code = group?.previousElementSibling;
      if (
        !group ||
        !code?.matches('span[hidden][id^="code-block-text-"]') ||
        code.id !== group.getAttribute("aria-describedby") ||
        code.children.length ||
        !code.textContent?.trim() ||
        codeBlocks.has(group)
      ) {
        return null;
      }
      codeBlocks.set(group, code.textContent);
    }
    for (const consoleElement of clone.querySelectorAll('[data-testid="code-console-container"]')) {
      if (!codeBlocks.has(consoleElement.closest('[role="group"]'))) {
        return null;
      }
    }
  }
  const originals = [content, ...content.querySelectorAll("*")];
  const copies = [clone, ...clone.querySelectorAll("*")];
  originals.forEach((element, index) => {
    const style = getComputedStyle(element);
    if (
      element.matches(omit) ||
      (excludeSelector && element.matches(excludeSelector)) ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      copies[index].remove();
    }
  });
  const chunks = [];
  const append = (text, pre = false) => {
    if (!text) {
      return;
    }
    const last = chunks.at(-1);
    if (last && !last.pre && !pre) {
      last.text += text;
    } else {
      chunks.push({
        text,
        pre,
      });
    }
  };
  const newline = () => {
    const last = chunks.at(-1);
    if (last && (last.pre || !/\n[ \t]*$/.test(last.text))) {
      append("\n");
    }
  };
  const visit = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? "";
      append(preserveLines && value.trim() ? value : value.replace(/\s+/g, " "));
      return;
    }
    if (!(node instanceof Element)) {
      return;
    }
    if (node.tagName === "BR") {
      return append("\n");
    }
    const code = codeBlocks.get(node) ?? node.getAttribute("data-chatgpt-copy-code");
    if (node.tagName === "PRE" || code != null) {
      newline();
      // Markdown 工具栏可能在 pre 内。仅读取唯一的 code 正文，排除语言名和复制说明。
      const blocks = preserveLines && code == null ? node.querySelectorAll("code") : [];
      const source = blocks.length === 1 ? blocks[0] : node;
      if (preserveLines && code == null) {
        for (const br of source.querySelectorAll("br")) br.replaceWith("\n");
        // Gemini 的高亮器有时把每行放在独立节点里，有时保留原生换行。
        // 只有行节点包含全部字符时才补换行，禁止从多份回执中摘取其中一份。
        const lines = source.querySelectorAll(
          ":scope > .line,:scope > .code-line,:scope > .hljs-line,:scope > [data-line],:scope > div",
        );
        if (lines.length > 1 && !source.textContent.includes("\n")) {
          const joined = Array.from(lines, (line) => line.textContent).join("\n");
          if (joined.replace(/\s/g, "") === source.textContent.replace(/\s/g, "")) {
            source.textContent = joined;
          }
        }
      }
      append(code ?? source.textContent ?? "", true);
      newline();
      return;
    }
    const block = /^(P|DIV|SECTION|ARTICLE|BLOCKQUOTE|H[1-6]|UL|OL|LI|TR)$/.test(node.tagName);
    if (block) {
      newline();
    }
    node.childNodes.forEach(visit);
    if (node.tagName === "TD" || node.tagName === "TH") {
      append("\t");
    }
    if (block) {
      newline();
    }
  };
  visit(clone);
  return chunks
    .map((chunk, index) => {
      if (chunk.pre) {
        return chunk.text;
      }
      let text = chunk.text.replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n");
      if (index === 0) {
        text = text.trimStart();
      }
      if (index === chunks.length - 1) {
        text = text.trimEnd();
      }
      return text;
    })
    .join("");
}

function buttonLabel(element) {
  return (element.getAttribute("aria-label") || element.getAttribute("title") || "").trim();
}

function availableButtons(root, selector) {
  return Array.from(root.querySelectorAll(selector)).filter(
    (element) =>
      !element.closest(CODE_BLOCKS) &&
      isRendered(element, true) &&
      !element.matches(':disabled,[aria-disabled="true"]'),
  );
}

const onlyOne = (candidates) => (candidates.length === 1 ? candidates[0] : undefined);

function findCopyButton(answer) {
  const find = (selector) => availableButtons(answer, selector);
  const known = find(COPY_BUTTONS);
  if (known.length) {
    return onlyOne(known);
  }
  const outsideCode = (element) => {
    for (
      let parent = element.parentElement;
      parent && parent !== answer;
      parent = parent.parentElement
    ) {
      if (parent.querySelector("pre,code")) {
        return false;
      }
    }
    return true;
  };
  const buttons = find(BUTTONS);
  const icons = buttons.filter(
    (button) =>
      (button.matches('[icon="copy"]') || button.querySelector(COPY_ICONS)) && outsideCode(button),
  );
  return icons.length
    ? onlyOne(icons)
    : onlyOne(
        buttons.filter((button) => {
          const label = buttonLabel(button);
          return COPY_LABEL.test(label) || (/^(copy|复制)$/i.test(label) && outsideCode(button));
        }),
      );
}

function resolveCopyMenu(answer, menu) {
  const trigger = onlyOne(availableButtons(answer, menu.triggerSelector));
  if (!trigger) {
    return;
  }
  if (!menu.ownerAttribute) {
    const findMenu = () => {
      const id = trigger.getAttribute("aria-controls");
      const controlled = id ? document.getElementById(id) : null;
      return controlled && isRendered(controlled, true) ? controlled : null;
    };
    return {
      trigger,
      item: () => {
        const panel = findMenu();
        return panel ? onlyOne(availableButtons(panel, menu.itemSelector)) : undefined;
      },
      isOpen: () => trigger.getAttribute("aria-expanded") === "true" && !!findMenu(),
    };
  }
  const ownerSelector = `[${menu.ownerAttribute}]`;
  const getOwner = (element) => element.closest(ownerSelector)?.getAttribute(menu.ownerAttribute);
  const owner = getOwner(trigger);
  if (owner) {
    return {
      trigger,
      item: () =>
        onlyOne(
          availableButtons(document, menu.itemSelector).filter(
            (element) => getOwner(element) === owner,
          ),
        ),
      isOpen: () =>
        Array.from(document.querySelectorAll('[role="menu"]')).some(
          (panel) =>
            isRendered(panel, true) &&
            (getOwner(panel) === owner ||
              Array.from(panel.querySelectorAll(ownerSelector)).some(
                (element) => getOwner(element) === owner,
              )),
        ),
    };
  }
}

function captureNativeReply(button, signal, timeout) {
  return new Promise((resolve) => {
    const token = crypto.randomUUID();
    const finish = (text) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      signal.removeEventListener("abort", cancel);
      if (button.getAttribute("data-sch-reply-copy-token") === token) {
        button.removeAttribute(COPY_TARGET_ATTR);
      }
      resolve(text);
    };
    const cancel = () => {
      window.postMessage(
        {
          source: HUB_SOURCE,
          type: CANCEL_COPY,
          token,
        },
        location.origin,
      );
      finish(null);
    };
    const onMessage = (event) => {
      if (
        event.source !== window ||
        event.origin !== location.origin ||
        !isHubMessage(event.data)
      ) {
        return;
      }
      const data = event.data;
      if (data.type !== "sch:replyCopyResult" || data.token !== token) {
        return;
      }
      const text = data.text;
      finish(typeof text == "string" && text.trim() && text.length <= 1000000 ? text : null);
    };
    const timer = setTimeout(cancel, timeout);
    signal.addEventListener("abort", cancel, {
      once: true,
    });
    if (signal.aborted) {
      return cancel();
    }
    window.addEventListener("message", onMessage);
    button.setAttribute(COPY_TARGET_ATTR, token);
    window.postMessage(
      {
        source: HUB_SOURCE,
        type: COPY_REPLY,
        token,
        expiresAt: Date.now() + timeout,
      },
      location.origin,
    );
  });
}

async function extractLatestReply(profile, signal) {
  const state = {
    fallback: false,
  };
  const result = await extractReply(profile, signal, state);
  return state.fallback
    ? {
        ...result,
        fallback: true,
      }
    : result;
}

async function extractReply(profile, signal, state) {
  if (signal.aborted || profile === false || (profile !== undefined && !isReplyConfig(profile))) {
    return {
      ok: false,
      error: "unavailable",
    };
  }
  let closeMenu;
  try {
    const current = resolveAnswer(profile);
    if (current.error) {
      return {
        ok: false,
        error: current.error,
      };
    }
    if (current.fallback) {
      state.fallback = true;
    }
    if (current.gemini) {
      const body = geminiBody(current.answer);
      if (body.error) return { ok: false, error: body.error };
    }
    const url = location.href;
    const hasChanged = () =>
      url !== location.href || resolveAnswer(profile).answer !== current.answer;
    let button;
    let missingConfigured = false;
    if (profile?.copyButtonSelector) {
      const selector = profile.copyButtonSelector;
      let candidates = availableButtons(current.answer, selector);
      const wasCopied = () => !!current.answer.querySelector(COPIED_ICONS);
      const lastCopy = lastCopyAt.get(current.answer);
      if (
        wasCopied() ||
        (!candidates.length && lastCopy !== undefined && Date.now() - lastCopy < COPY_RESET_MS)
      ) {
        await waitFor(
          () =>
            !current.answer.isConnected ||
            (!wasCopied() && availableButtons(current.answer, selector).length > 0),
          {
            signal,
            timeout: COPY_RESET_MS,
          },
        );
        if (signal.aborted) {
          return {
            ok: false,
            error: "unavailable",
          };
        }
        if (hasChanged()) {
          return {
            ok: false,
            error: "changed",
          };
        }
        if (wasCopied()) {
          return extractDomReply(current.answer, profile);
        }
        candidates = availableButtons(current.answer, selector);
      }
      button = onlyOne(candidates);
      missingConfigured = !candidates.length;
    } else {
      button = findCopyButton(current.answer);
    }
    if (!button && profile?.copyMenu) {
      const menu = resolveCopyMenu(current.answer, profile.copyMenu);
      if (menu) {
        if (!menu.isOpen()) {
          menu.trigger.click();
          closeMenu = () => {
            if (url === location.href && isRendered(menu.trigger, true) && menu.isOpen()) {
              menu.trigger.click();
            }
          };
        }
        button =
          (await waitFor(menu.item, {
            signal,
            timeout: MENU_TIMEOUT_MS,
          })) ?? undefined;
        if (signal.aborted) {
          return {
            ok: false,
            error: "unavailable",
          };
        }
        if (hasChanged()) {
          return {
            ok: false,
            error: "changed",
          };
        }
      }
    }
    if (!button && missingConfigured) {
      button = findCopyButton(current.answer);
      if (button) {
        state.fallback = true;
      }
    }
    if (!button) {
      return extractDomReply(current.answer, profile);
    }
    const isManus =
      location.origin === "https://manus.im" &&
      profile?.contentSelector &&
      current.answer.matches("[data-turn-id], .latest-chat-reply, [data-event-id]");
    const text = await captureNativeReply(button, signal, isManus ? 750 : REPLY_TIMEOUT_MS);
    if (signal.aborted) {
      return {
        ok: false,
        error: "unavailable",
      };
    }
    if (hasChanged()) {
      return {
        ok: false,
        error: "changed",
      };
    }
    if (text && profile?.copyButtonSelector && !missingConfigured) {
      lastCopyAt.set(current.answer, Date.now());
    }
    if (!text && (isManus || current.gemini || isCopilotAnswer(current.answer))) {
      return extractDomReply(current.answer, profile);
    }
    if (
      text &&
      location.origin === "https://felo.ai" &&
      profile?.contentSelector &&
      current.answer.matches(".thread-item") &&
      /\n \S/.test(text) &&
      current.answer.querySelector("pre")
    ) {
      const dom = extractDomReply(current.answer, profile);
      if (
        dom.ok &&
        /\n {2,}\S/.test(dom.text) &&
        dom.text.replace(/\n {2,}(?=\S)/g, "\n ").replace(/\n$/, "") === text.replace(/\n$/, "")
      ) {
        return dom;
      }
    }
    return text
      ? {
          ok: true,
          text,
          source: "nativeCopy",
        }
      : {
          ok: false,
          error: "unavailable",
        };
  } catch {
    return {
      ok: false,
      error: "unavailable",
    };
  } finally {
    closeMenu?.();
  }
}

export { extractLatestReply, extractDomReply, resolveAnswer, isRendered, serializeAnswer };
