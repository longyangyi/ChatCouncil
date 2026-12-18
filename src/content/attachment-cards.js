// 各平台的附件容器与状态标记。预览图、文本、进度条和状态属性共同决定卡片状态。

import { isVisible, normalizeText, composerRegion } from "./dom.js";

const ATTACHMENT_PROFILES = {
  copilot: {
    container: ".fx-AttachmentList",
    card: ".fx-Attachment",
    pending: ".fx-Attachment__progress",
  },
  "qwen-chat": {
    container: ".file-card-list",
    pending: '[class*="-uploading"]',
    failed: '[class*="-error"]',
    uploadedPreview: true,
  },
  zai: {
    container: ".chip-scroll",
    card: 'button, [role="button"]',
    pending: '[class^="spinner_"]',
  },
  metaso: {
    card: '[data-testid="_HomeSearchBox.NextImage.detail"]',
    loadedPreview: true,
  },
  longcat: {
    container: ".upload-item-list-cont",
    pending: ".mtd-progress",
  },
  yuewen: {
    card: '[draggable="false"].group',
    pending: '[class*="backdrop-blur"]',
  },
  diandian: {
    container: ".image-pure-upload-preview",
    card: ".image-pure-upload-preview__item",
    pending: ".image-pure-upload-preview__mask",
  },
};
const CARD_SELECTOR =
  '[data-attachment], [data-file-name], [data-filename], [data-testid*="attachment" i], [data-testid*="file-card" i], [role="listitem"]';
const PENDING_TEXT =
  /上传中|正在上传|解析中|处理中|等待|排队|\b(uploading|parsing|processing|pending|loading|queued)\b/i;
const FAILED_TEXT =
  /上传失败|解析失败|处理失败|不支持|格式错误|\b(failed|failure|error|unsupported)\b/i;
const READY_TEXT =
  /^(ready|parsed|complete|completed|success|succeeded|上传完成|解析完成|处理完成|已就绪)$/i;
const FILE_EXTENSION = /\.[a-z][a-z\d]{0,11}$/i;

function selectAll(root, selector) {
  return [...root.querySelectorAll(selector)];
}

function isVisibleNode(node) {
  let element = node;
  while (element && !(element instanceof HTMLElement)) {
    element = element.parentElement;
  }
  return !!element && isVisible(element);
}

function containsVisible(element, selector) {
  return (
    !!selector && (element.matches(selector) || selectAll(element, selector).some(isVisibleNode))
  );
}

function imageFingerprint(element) {
  return (element instanceof HTMLImageElement ? [element] : [...element.querySelectorAll("img")])
    .map((image) => image.currentSrc || image.src)
    .filter(Boolean)
    .join("\0");
}

function hasLoadedImage(element) {
  return (
    element instanceof HTMLImageElement ? [element] : [...element.querySelectorAll("img")]
  ).some((image) => image.complete && image.naturalWidth > 0 && isVisible(image));
}

function hasUploadedImage(element, files) {
  return (
    element instanceof HTMLImageElement ? [element] : [...element.querySelectorAll("img")]
  ).some((image) => {
    if (!image.complete || !image.naturalWidth || !isVisible(image)) {
      return false;
    }
    try {
      const url = new URL(image.currentSrc || image.src);
      if (!/^https?:$/.test(url.protocol)) {
        return false;
      }
      const basename = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      return files.some((file) => basename === file.name || basename.endsWith(`_${file.name}`));
    } catch {
      return false;
    }
  });
}

function isCandidateCard(element, files) {
  const text = normalizeText(element.textContent ?? "");
  return (
    !!element.querySelector('img, [role="progressbar"], progress') ||
    element instanceof HTMLImageElement ||
    files.some((file) => text.includes(normalizeText(file.name))) ||
    !!text.match(/[^\s]+\.[a-z][a-z\d]{0,11}(?:\s|$)/i) ||
    element.matches(CARD_SELECTOR)
  );
}

function attachmentRoot(composer, profile) {
  const region = composerRegion(composer);
  let largest = region;
  for (
    let parent = region;
    parent &&
    parent !== document.body &&
    !(parent.getBoundingClientRect().height > innerHeight * 0.75);
    parent = parent.parentElement
  ) {
    largest = parent;
    if (
      (profile.container && parent.querySelector(profile.container)) ||
      (profile.card && parent.querySelector(profile.card)) ||
      parent.querySelector(CARD_SELECTOR)
    ) {
      return parent;
    }
  }
  return largest;
}

function genericCards(root, composer, files) {
  const cards = selectAll(root, CARD_SELECTOR).filter(
    (element) => !element.contains(composer) && !composer.contains(element),
  );
  const nodes = new Set();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    const text = normalizeText(walker.currentNode.textContent ?? "");
    if (
      parent &&
      !composer.contains(parent) &&
      isVisible(parent) &&
      (files.some((file) => text === normalizeText(file.name)) ||
        (text.length < 260 && FILE_EXTENSION.test(text)))
    ) {
      nodes.add(parent);
    }
  }
  if (!nodes.size && files.every((file) => /^image\//.test(file.type))) {
    for (const image of root.querySelectorAll("img")) {
      if (
        isVisible(image) &&
        image.getBoundingClientRect().width >= 24 &&
        !composer.contains(image) &&
        !/avatar|profile|logo/i.test(image.alt)
      ) {
        nodes.add(image);
      }
    }
  }
  const leaves = [...nodes];
  return [
    ...cards,
    ...leaves.map((leaf) => {
      let card = leaf;
      for (
        let parent = leaf.parentElement;
        parent &&
        parent !== root &&
        !(
          parent.contains(composer) ||
          leaves.some((other) => other !== leaf && parent.contains(other))
        );
        parent = parent.parentElement
      ) {
        card = parent;
      }
      return card;
    }),
  ];
}

function observeAttachments(profileName, composer, files) {
  const profile = ATTACHMENT_PROFILES[profileName];
  const root = attachmentRoot(composer, profile);
  const containers = profile.container ? selectAll(root, profile.container) : [];
  const cards = (containers.length ? containers : [root])
    .flatMap((container) => {
      const matches = profile.card
        ? selectAll(container, profile.card).filter((element) => isCandidateCard(element, files))
        : [];
      const generic = genericCards(container, composer, files);
      const candidates = [...matches, ...generic];
      const children = containers.length
        ? [...container.children].filter(
            (element) => element instanceof HTMLElement && isCandidateCard(element, files),
          )
        : [];
      return [
        ...candidates,
        ...children.filter((element) => !candidates.some((other) => element.contains(other))),
      ];
    })
    .filter(
      (element) => isVisible(element) && !element.contains(composer) && !composer.contains(element),
    );
  const unique = [...new Set(cards)];
  return unique
    .filter((element) => !unique.some((other) => other !== element && other.contains(element)))
    .map((card) => {
      const elements = [card, ...selectAll(card, "*")].filter(
        (element) => isVisibleNode(element) && !element.closest('[role="tooltip"]'),
      );
      const states = elements
        .filter((element) => !element.hasAttribute("data-tooltip-trigger"))
        .flatMap((element) =>
          ["data-status", "data-upload-status", "data-parse-status", "data-state"].flatMap(
            (attribute) => {
              const value = element.getAttribute(attribute);
              return value && !/^(closed|open)$/i.test(value) ? [value] : [];
            },
          ),
        );
      const classes = elements
        .flatMap((element) => [...element.classList])
        .filter((className) => !className.includes(":"))
        .map((className) => className.replace(/([a-z\d])([A-Z])/g, "$1-$2"));
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      const parts = [];
      while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement;
        const value = normalizeText(walker.currentNode.textContent ?? "");
        const button = parent.closest('button, [role="button"]');
        if (!(button && button !== card)) {
          if (
            isVisible(parent) &&
            !parent.closest('[aria-hidden="true"], [role="tooltip"]') &&
            !files.some((file) => value === normalizeText(file.name)) &&
            !FILE_EXTENSION.test(value)
          ) {
            parts.push(value);
          }
        }
      }
      const text = parts.join(" ");
      const resourceKey = imageFingerprint(card);
      const base = {
        name: "*",
        element: card,
        fingerprint: `${normalizeText(card.textContent ?? "")}\0${states.join(" ")}\0${resourceKey}`,
        resourceKey,
      };
      if (
        containsVisible(card, profile.failed) ||
        FAILED_TEXT.test(text) ||
        states.some((state) => FAILED_TEXT.test(state)) ||
        classes.some((className) => /(?:^|[-_])(error|failed|failure)(?:$|[-_])/i.test(className))
      ) {
        return {
          ...base,
          status: "failed",
          explicitReady: false,
        };
      }
      if (
        containsVisible(card, profile.pending) ||
        PENDING_TEXT.test(text) ||
        states.some((state) => PENDING_TEXT.test(state)) ||
        classes.some((className) =>
          /(?:^|[-_])(uploading|parsing|processing|pending|loading|spinner)(?:$|[-_])/i.test(
            className,
          ),
        ) ||
        elements.some(
          (element) =>
            element.getAttribute("aria-busy") === "true" ||
            element.getAttribute("role") === "progressbar" ||
            (element instanceof HTMLProgressElement && element.position < 1),
        )
      ) {
        return {
          ...base,
          status: "pending",
          explicitReady: false,
          phase: "upload",
        };
      }
      if (
        states.some(
          (state) =>
            !READY_TEXT.test(state) && !PENDING_TEXT.test(state) && !FAILED_TEXT.test(state),
        )
      ) {
        return {
          ...base,
          status: "unknown",
          explicitReady: false,
        };
      }
      if (
        states.some((state) => READY_TEXT.test(state)) ||
        parts.some((part) => READY_TEXT.test(part)) ||
        (profile.loadedPreview && hasLoadedImage(card)) ||
        (profile.uploadedPreview && hasUploadedImage(card, files))
      ) {
        return {
          ...base,
          status: "ready",
          explicitReady: true,
        };
      }
      if (profile.loadedPreview) {
        return {
          ...base,
          status: "unknown",
          explicitReady: false,
        };
      }
      const remaining = text
        .replace(/\d+(?:[.,]\d+)?\s*[KMGT]?i?B\b/gi, "")
        .replace(
          /\b(png|jpe?g|gif|webp|pdf|txt|docx?|xlsx?|pptx?|csv|删除|移除|remove|delete)\b/gi,
          "",
        )
        .replace(/[\s|·•,，:：/\\()（）\-×]+/g, "");
      const recognized =
        containers.length > 0 ||
        (!!profile.card && card.matches(profile.card)) ||
        card.matches(CARD_SELECTOR) ||
        isCandidateCard(card, files);
      return {
        ...base,
        status: recognized && !remaining && !states.length ? "ready" : "unknown",
        explicitReady: false,
      };
    });
}

export { observeAttachments };
