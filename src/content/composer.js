// 优先使用已配置的编辑器。对于自定义页面，按尺寸、标签和邻近控件为输入框评分。

import {
  hasSelector,
  findElement,
  describeSelector,
  isVisible,
  isDisabled,
  isEditable,
  hasMatchingAncestor,
  describeControl,
  countKeywords,
  buildSelector,
} from "./dom.js";
import { waitFor, throwIfAborted, delay } from "./async.js";
import { BING_INPUT } from "./search-adapters.js";
import { documentSite } from "./document-sites.js";

function rankCandidates(candidates, { minScore, margin }) {
  const ranked = [...candidates].sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best || best.score < minScore) {
    return {
      best: null,
      confident: false,
      candidates: ranked,
    };
  }
  const second = ranked[1];
  const confident = !second || best.score - second.score >= margin;
  return {
    best: best.element,
    confident,
    candidates: ranked,
  };
}

const EDITORS = `textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], ${BING_INPUT}`;
const EDITOR_KEYWORDS = [
  "prompt",
  "message",
  "chat",
  "ask",
  "composer",
  "editor",
  "textbox",
  "question",
  "query",
  "input",
  "send",
  "talk",
  "type",
  "输入",
  "提问",
  "发送",
  "消息",
  "问题",
  "聊天",
  "对话",
];
const EXCLUDED_KEYWORDS = [
  "search",
  "rename",
  "title",
  "comment",
  "feedback",
  "email",
  "password",
  "login",
  "signin",
  "sign-in",
  "code",
  "cell",
  "note",
  "memo",
  "filter",
  "tag",
  "name",
  "system",
  "instruction",
  "搜索",
  "标题",
  "评论",
  "反馈",
  "重命名",
];
const NAV_SELECTOR =
  'nav, aside, header, footer, [role="navigation"], [role="complementary"], [role="menu"], [role="listbox"]';
const isNavigation = (element) => {
  try {
    return element.matches(NAV_SELECTOR);
  } catch {
    return false;
  }
};
const isDialog = (element) => {
  try {
    return element.matches('dialog, [role="dialog"], [aria-modal="true"]');
  } catch {
    return false;
  }
};

function collectEditors() {
  const candidates = Array.from(document.querySelectorAll(EDITORS)).filter(
    (element) =>
      element instanceof HTMLElement &&
      isEditable(element) &&
      !isDisabled(element) &&
      isEditorVisible(element),
  );
  const editors = new Set(candidates);
  return candidates.filter(
    (element) =>
      !hasMatchingAncestor(element, (ancestor) => editors.has(ancestor) && isEditable(ancestor)),
  );
}

function isEditorVisible(element) {
  if (!isVisible(element)) {
    return false;
  }
  let node = element;
  while (node) {
    if (
      node.getAttribute("aria-hidden") === "true" ||
      parseFloat(window.getComputedStyle(node).opacity) <= 0.01
    ) {
      return false;
    }
    node = node.parentElement;
  }
  return true;
}

function nearbyControls(element) {
  let current = element;
  let depth = 0;
  while (
    current &&
    current !== document.body &&
    depth < 5 &&
    !(current.getBoundingClientRect().height > window.innerHeight * 0.6)
  ) {
    const fileInput = current.querySelector('input[type="file"]') !== null;
    const buttons = current.querySelectorAll('button, [role="button"]').length;
    if (fileInput || buttons > 0) {
      return {
        fileInput,
        buttons,
      };
    }
    current = current.parentElement;
    depth++;
  }
  return {
    fileInput: false,
    buttons: 0,
  };
}

function scoreEditor(element) {
  const reasons = [];
  let score = 0;
  const rect = element.getBoundingClientRect();
  const width = Math.max(window.innerWidth, 1);
  const height = Math.max(window.innerHeight, 1);
  if (
    element.matches('form#sb_form :is(input[type="search"], textarea)#sb_form_q[name="q"]') ||
    element.matches('textarea.b_csb_input[id^="b_copilot_composer_"]')
  ) {
    score += 100;
    reasons.push("bing-composer");
  }
  const ratio = rect.width / width;
  if (ratio >= 0.3) {
    score += 20;
    reasons.push("wide");
  } else {
    if (ratio < 0.12) {
      score -= 20;
      reasons.push("narrow");
    }
  }
  if ((rect.top + rect.height / 2) / height >= 0.5) {
    score += 15;
    reasons.push("lower-half");
  }
  if (rect.height >= 20 && rect.height <= height * 0.6) {
    score += 5;
  } else {
    if (rect.height > height * 0.6) {
      score -= 15;
      reasons.push("too-tall");
    }
  }
  const attributes = describeControl(element);
  const positive = countKeywords(attributes, EDITOR_KEYWORDS);
  const negative = countKeywords(attributes, EXCLUDED_KEYWORDS);
  if (positive) {
    score += Math.min(positive, 3) * 12;
    reasons.push(`kw+${positive}`);
  }
  if (negative) {
    score -= Math.min(negative, 3) * 20;
    reasons.push(`kw-${negative}`);
  }
  if (element.getAttribute("role") === "textbox") {
    score += 8;
    reasons.push("role=textbox");
  }
  if (element instanceof HTMLTextAreaElement || element.getAttribute("contenteditable") !== null) {
    score += 5;
  }
  if (hasMatchingAncestor(element, isNavigation)) {
    score -= 40;
    reasons.push("in-nav/aside");
  }
  if (hasMatchingAncestor(element, isDialog)) {
    score -= 15;
    reasons.push("in-dialog");
  }
  if (element.closest("form")) {
    score += 10;
    reasons.push("in-form");
  }
  const nearby = nearbyControls(element);
  if (nearby.fileInput) {
    score += 25;
    reasons.push("near-file-input");
  }
  if (nearby.buttons > 0) {
    score += 10;
    reasons.push(`near-buttons:${nearby.buttons}`);
  }
  if (document.activeElement === element) {
    score += 5;
    reasons.push("focused");
  }
  return {
    element,
    score,
    reasons,
  };
}

function discoverEditor() {
  return rankCandidates(collectEditors().map(scoreEditor), {
    minScore: 0,
    margin: 10,
  });
}

const EDITOR_TIMEOUT_MS = 30000;
const EDITOR_RETRY_MS = 2000;

function isComposerReady(element) {
  return (
    !!element &&
    element.isConnected &&
    isVisible(element) &&
    isEditable(element) &&
    !isDisabled(element)
  );
}

function resolveComposer(config) {
  if (hasSelector(config.inputSelector)) {
    const configured = findElement(config.inputSelector);
    return {
      element: isComposerReady(configured) ? configured : null,
      source: "configured",
      selector: describeSelector(config.inputSelector),
    };
  }
  // 千问侧栏也有输入控件，不能在聊天编辑器加载或被弹窗遮挡时改填其他字段。
  if (config.id === "Qwen" && document.querySelector("[data-chat-input-shell]")) {
    const selector = '[data-chat-input-shell] [data-slate-editor="true"][contenteditable="true"]';
    const editors = [...document.querySelectorAll(selector)];
    if (editors.length) {
      const active = editors.filter(
        (element) => isEditorVisible(element) && isComposerReady(element),
      );
      return { element: active.length === 1 ? active[0] : null, source: "configured", selector };
    }
  }
  const site = documentSite(config.id);
  if (site) {
    const editors = [...document.querySelectorAll(site.editor)].filter(
      (editor) =>
        !editor.closest("nav,aside,article,[role=dialog],[role=log],[data-message-author-role]") &&
        isEditorVisible(editor) &&
        isComposerReady(editor),
    );
    if (editors.length === 1) {
      return { element: editors[0], source: "configured", selector: site.editor };
    }
  }
  const discovery = discoverEditor();
  return discovery.best
    ? {
        element: discovery.best,
        source: "auto",
        selector: buildSelector(discovery.best),
        score: discovery.candidates[0]?.score,
      }
    : {
        element: null,
        source: "none",
        selector: "",
      };
}

async function findComposer(config, signal) {
  return waitFor(
    () => {
      const result = resolveComposer(config);
      return isComposerReady(result.element) ? result : null;
    },
    {
      timeout: EDITOR_TIMEOUT_MS,
      interval: 200,
      signal,
    },
  );
}

async function waitForComposer(config, { signal } = {}) {
  const initial = await findComposer(config, signal);
  throwIfAborted(signal);
  if (initial?.element) {
    return initial.element;
  }
  while (true) {
    await delay(EDITOR_RETRY_MS, signal);
    const element = resolveComposer(config).element;
    if (isComposerReady(element)) {
      return element;
    }
  }
}

export {
  rankCandidates,
  discoverEditor,
  isComposerReady,
  resolveComposer,
  findComposer,
  waitForComposer,
};
