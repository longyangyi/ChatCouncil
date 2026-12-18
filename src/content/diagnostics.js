// 收集页面适配诊断信息，包括当前配置、实际目标以及候选元素评分。

import {
  hasSelector,
  findElement,
  describeSelector,
  isVisible,
  normalizeText,
  composerRegion,
  describeControl,
  buildSelector,
} from "./dom.js";
import { detectScroller } from "./scroll-container.js";
import { discoverEditor, resolveComposer } from "./composer.js";
import { listFileInputs, discoverFileInput } from "./file-input.js";
import { discoverSendButton } from "./send-discovery.js";

function diagnosePage(config) {
  const editors = discoverEditor();
  const resolved = resolveComposer(config);
  const input = resolved.element;
  const buttons = input ? discoverSendButton(input) : null;
  const sendButton = hasSelector(config.sendButtonSelector)
    ? findElement(config.sendButtonSelector)
    : null;
  const fileMatch = input ? discoverFileInput(input) : null;
  const fileInput = hasSelector(config.fileInputSelector)
    ? findElement(config.fileInputSelector)
    : null;
  const scroller = hasSelector(config.scrollContainerSelector)
    ? findElement(config.scrollContainerSelector)
    : null;
  const region = input ? composerRegion(input) : null;
  const selector = [
    "button",
    '[role="button"]',
    "[tabindex]",
    '[class*="send" i]',
    '[class*="submit" i]',
    '[class*="arrow" i]',
    "[aria-label]",
    "svg",
  ].join(",");
  const roots = [region, region?.parentElement, document.body].filter(
    (root, index, all) => root instanceof HTMLElement && all.indexOf(root) === index,
  );
  const controls = [
    ...new Set(roots.flatMap((root) => Array.from(root.querySelectorAll(selector)))),
  ]
    .filter(isVisible)
    .filter((element) => {
      if (region?.contains(element)) {
        return true;
      }
      const attributes = describeControl(element, true);
      return /send|submit|arrow|发送|提交|确认/i.test(attributes);
    })
    .slice(0, 30)
    .map((element) => ({
      selector: buildSelector(element),
      attributes: describeControl(element, false).slice(0, 500),
      text: normalizeText(element.innerText || element.textContent || "").slice(0, 200),
      html: element.outerHTML.slice(0, 800),
    }));
  return {
    chatAppId: config.id,
    url: location.href,
    input: {
      configured: describeSelector(config.inputSelector),
      resolved: buildSelector(input),
      source: resolved.source,
      candidates: editors.candidates.slice(0, 6).map((candidate) => ({
        selector: buildSelector(candidate.element),
        score: candidate.score,
        reasons: candidate.reasons,
      })),
    },
    sendButton: {
      configured: describeSelector(config.sendButtonSelector),
      resolved: buildSelector(sendButton ?? buttons?.best),
      confident: !!sendButton || !!buttons?.confident,
      candidates: (buttons?.candidates ?? []).slice(0, 8).map((candidate) => ({
        selector: buildSelector(candidate.element),
        score: candidate.score,
        reasons: candidate.reasons,
      })),
    },
    fileInput: {
      configured: describeSelector(config.fileInputSelector),
      resolved: buildSelector(fileInput ?? fileMatch?.input),
      strategy: fileInput ? "configured" : (fileMatch?.strategy ?? "none"),
      all: listFileInputs().map((inputElement) => ({
        selector: buildSelector(inputElement),
        accept: inputElement.accept,
        multiple: inputElement.multiple,
      })),
    },
    composerRegion: buildSelector(region),
    composerControls: controls,
    scrollContainer: {
      configured: describeSelector(config.scrollContainerSelector),
      resolved: buildSelector(scroller ?? detectScroller()),
    },
  };
}

export { diagnosePage };
