// 知乎直答的附件卡片按文件名匹配，区分文件上传和解析阶段。

import { isVisible, normalizeText, composerRegion } from "./dom.js";

const ZHIHU_PENDING =
  /上传中|正在上传|解析中|正在解析|处理中|正在处理|等待解析|排队中|\b(uploading|parsing|processing|pending|loading)\b/i;
const ZHIHU_FAILED =
  /上传失败|解析失败|处理失败|文件失败|不支持|格式错误|\b(failed|failure|error|unsupported)\b/i;
const ZHIHU_PARSING = /解析中|正在解析|处理中|正在处理|等待解析|\b(parsing|processing)\b/i;
const ZHIHU_READY = /^(解析完成|解析成功|已就绪|ready|parsed)$/i;
const FILE_SIZE = /\d+(?:[.,]\d+)?\s*(?:[KMGT]?i?B|字节)(?![a-z])/gi;
const FILE_SUFFIX = /\.[a-z\d]{1,12}$/i;
const FILENAME_SUFFIX = /\.[a-z][a-z\d]{0,11}$/i;

function visibleStatusText(root, excluded) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const text = [];
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (
      !parent ||
      !isVisible(parent) ||
      parent.closest('[aria-hidden="true"], [role="tooltip"], button, [role="button"]')
    ) {
      continue;
    }
    const value = normalizeText(walker.currentNode.textContent ?? "");
    if (
      value &&
      !excluded.has(value) &&
      !excluded.has(normalizeText(parent.getAttribute("title") ?? ""))
    ) {
      text.push(value);
    }
  }
  return text.join(" ");
}

function inspectZhihuCard(card, name, excluded) {
  const text = visibleStatusText(card, excluded);
  const elements = [card, ...card.querySelectorAll("*")].filter(
    (element) => !element.closest('[aria-hidden="true"], [role="tooltip"]') && isVisible(element),
  );
  const states = elements
    .flatMap((element) =>
      ["data-state", "data-status", "data-upload-status", "data-parse-status"].flatMap(
        (attribute) => {
          const value = element.getAttribute(attribute);
          return value ? [value] : [];
        },
      ),
    )
    .join(" ");
  const classes = elements
    .flatMap((element) => [...element.classList])
    .filter((className) => !className.includes(":"));
  const base = {
    name,
    element: card,
    fingerprint: `${text}\0${states}`,
  };
  if (
    ZHIHU_FAILED.test(text) ||
    ZHIHU_FAILED.test(states) ||
    classes.some((className) => /(?:^|[-_])(error|failed)(?:$|[-_])/i.test(className))
  ) {
    return {
      ...base,
      status: "failed",
      explicitReady: false,
    };
  }
  if (
    elements.some(
      (element) =>
        element.getAttribute("aria-busy") === "true" ||
        element.getAttribute("role") === "progressbar" ||
        (element instanceof HTMLProgressElement && element.position < 1),
    ) ||
    ZHIHU_PENDING.test(text) ||
    ZHIHU_PENDING.test(states) ||
    classes.some((className) =>
      /(?:^|[-_])(uploading|parsing|pending|loading|processing|spinner)(?:$|[-_])/i.test(className),
    )
  ) {
    return {
      ...base,
      status: "pending",
      explicitReady: false,
      phase:
        ZHIHU_PARSING.test(text) ||
        ZHIHU_PARSING.test(states) ||
        classes.some((className) => /(?:^|[-_])(parsing|processing)(?:$|[-_])/i.test(className))
          ? "parse"
          : "upload",
    };
  }
  const extension = name.match(FILE_SUFFIX)?.[0].slice(1);
  const extensionPattern = extension ? RegExp(`\\b${extension}\\b`, "gi") : null;
  const hasFileInfo = !!extensionPattern && extensionPattern.test(text) && !!text.match(FILE_SIZE);
  const remaining = text
    .replace(extensionPattern ?? /$^/, "")
    .replace(FILE_SIZE, "")
    .replace(/[\s|·•,，:：/\\()（）\-]+/g, "");
  return ZHIHU_READY.test(remaining) ||
    elements.some(
      (element) =>
        /^(ready|parsed)$/i.test(element.getAttribute("data-state") ?? "") ||
        /^(ready|parsed)$/i.test(element.getAttribute("data-status") ?? "") ||
        /^(ready|parsed|complete|completed|success|succeeded)$/i.test(
          element.getAttribute("data-parse-status") ?? "",
        ),
    )
    ? {
        ...base,
        status: "ready",
        explicitReady: true,
      }
    : {
        ...base,
        status: hasFileInfo && !remaining && !states ? "ready" : "unknown",
        explicitReady: false,
      };
}

function observeZhihuAttachments(composer, files) {
  const root =
    composer.closest('[data-testid="Block:zhida_input_box"]') ?? composerRegion(composer);
  const names = new Set(files.map((file) => normalizeText(file.name)));
  const labels = new Map();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const element = walker.currentNode.parentElement;
    if (
      !element ||
      composer.contains(element) ||
      element.closest('button, [role="button"], [aria-hidden="true"]')
    ) {
      continue;
    }
    const text = normalizeText(walker.currentNode.textContent ?? "");
    if (names.has(text) || (text.length <= 260 && FILENAME_SUFFIX.test(text))) {
      labels.set(element, text);
    }
  }
  for (const element of root.querySelectorAll("[title]")) {
    const text = normalizeText(element.title);
    if (names.has(text) && !composer.contains(element)) {
      labels.set(element, text);
    }
  }
  const leaves = [...labels.keys()].filter(
    (element, index, all) => !all.some((other) => other !== element && element.contains(other)),
  );
  const cards = [];
  const excluded = new Set([...names, ...labels.values()]);
  for (const element of leaves) {
    const name = labels.get(element);
    if (!isVisible(element)) {
      continue;
    }
    let card = element;
    for (
      let parent = element.parentElement;
      parent &&
      parent !== root &&
      !(
        parent.contains(composer) ||
        parent.querySelector('textarea, [contenteditable], input:not([type="file"])') ||
        leaves.some((other) => other !== element && parent.contains(other))
      );
      parent = parent.parentElement
    ) {
      card = parent;
    }
    if (card !== element) {
      cards.push(inspectZhihuCard(card, name, excluded));
    }
  }
  return cards;
}

export { observeZhihuAttachments };
