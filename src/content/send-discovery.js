// 启发式识别发送按钮。最高分候选仍需符合发送语义且与次高分拉开差距。

import {
  isVisible,
  isDisabled,
  rectCenter,
  composerRegion,
  describeControl,
  countKeywords,
} from "./dom.js";
import { rankCandidates } from "./composer.js";

const SEND_CONTROLS = [
  "button",
  '[role="button"]',
  'input[type="submit"]',
  '[data-testid*="send" i]',
  '[data-test-id*="send" i]',
  '[class*="send" i]',
].join(",");
const SEND_KEYWORDS = ["send", "submit", "enter", "发送", "提交", "发起"];
const OTHER_KEYWORDS =
  "stop.cancel.attach.upload.file.image.photo.camera.mic.voice.audio.speech.dictate.dictation.record.recording.search.deep.think.thinking.reason.reasoning.model.plus.add.menu.setting.settings.option.options.more.tool.tools.emoji.close.clear.delete.history.share.copy.regenerate.retry.like.dislike.edit.expand.collapse.toggle.switch.dropdown.停止.取消.附件.上传.图片.文件.语音.搜索.深度.思考.模型.设置.更多.联网.新建.历史.分享.复制.重新.编辑.插件.技能.知识库".split(
    ".",
  );

function sendButtonRegion(composer) {
  const controls = (root) =>
    Array.from(root.querySelectorAll(SEND_CONTROLS)).filter(
      (control) => !composer.contains(control),
    );
  let current = composer;
  let depth = 0;
  let region = composer;
  while (current && current !== document.body) {
    const rect = current.getBoundingClientRect();
    if (
      rect.height > window.innerHeight * 0.75 ||
      (rect.width > window.innerWidth * 0.98 && rect.height > window.innerHeight * 0.5)
    ) {
      break;
    }
    region = current;
    if (controls(current).length >= 2 && depth >= 1) {
      const parent = current.parentElement;
      if (
        parent &&
        parent !== document.body &&
        parent.getBoundingClientRect().height <= window.innerHeight * 0.6
      ) {
        region = parent;
      }
      break;
    }
    current = current.parentElement;
    depth++;
  }
  if (!controls(region).length) {
    const fallback = composerRegion(composer);
    if (fallback !== composer && fallback.contains(composer)) {
      region = fallback;
    }
  }
  return region;
}

function scoreSendButton(button, composer, index, total, extra = "") {
  const reasons = [];
  let score = 0;
  const rect = button.getBoundingClientRect();
  const inputRect = composer.getBoundingClientRect();
  const attributes = `${describeControl(button, true)} ${extra}`;
  const positive = countKeywords(attributes, SEND_KEYWORDS);
  const negative = countKeywords(attributes, OTHER_KEYWORDS);
  if (positive) {
    score += 60;
    reasons.push(`kw+${positive}`);
  }
  if (negative) {
    score -= 60;
    reasons.push(`kw-${negative}`);
  }
  if ((button.getAttribute("type") || "").toLowerCase() === "submit") {
    score += 40;
    reasons.push("type=submit");
  }
  if (button.getAttribute("aria-haspopup") || button.getAttribute("aria-expanded") !== null) {
    score -= 40;
    reasons.push("popup-trigger");
  }
  if (button.closest('[role="menu"], [role="listbox"], [role="dialog"], nav, aside')) {
    score -= 40;
    reasons.push("in-menu");
  }
  const center = rectCenter(rect);
  const inputCenter = rectCenter(inputRect);
  if (center.x >= inputCenter.x) {
    score += 15;
    reasons.push("right-side");
    if (center.x >= inputRect.right - 8) {
      score += 10;
    }
  } else {
    if (center.x < inputRect.left + inputRect.width * 0.25) {
      score -= 10;
      reasons.push("left-side");
    }
  }
  if (Math.abs(center.y - inputRect.bottom) <= 40) {
    score += 15;
    reasons.push("bottom-aligned");
  } else {
    if (center.y < inputRect.top - 40) {
      score -= 20;
      reasons.push("above-input");
    }
  }
  if (rect.width >= 20 && rect.width <= 72 && rect.height >= 20 && rect.height <= 72) {
    score += 10;
    reasons.push("icon-size");
  } else {
    if (rect.width > 200) {
      score -= 20;
      reasons.push("too-wide");
    }
  }
  const hasIcon = button.querySelector("svg, img") !== null;
  const text = (button.textContent || "").trim();
  if (hasIcon && text.length === 0) {
    score += 5;
    reasons.push("icon-only");
  } else {
    if (text.length > 12) {
      score -= 10;
      reasons.push("long-label");
    }
  }
  if (index === total - 1) {
    score += 8;
    reasons.push("last");
  }
  if (isDisabled(button)) {
    reasons.push("disabled");
  }
  return {
    element: button,
    score,
    reasons,
  };
}

function discoverSendButton(composer) {
  const region = sendButtonRegion(composer);
  const attributes = new Map();
  const controls = [];
  for (const node of Array.from(region.querySelectorAll(SEND_CONTROLS))) {
    const element = node instanceof HTMLElement ? node : node.parentElement;
    if (!element) {
      continue;
    }
    const closest = element.closest('button, [role="button"], input[type="submit"]');
    const button = closest instanceof HTMLElement && region.contains(closest) ? closest : element;
    if (!isVisible(button) || composer.contains(button) || button.contains(composer)) {
      continue;
    }
    controls.push(button);
    const labels = attributes.get(button) ?? [];
    labels.push(describeControl(node, true));
    attributes.set(button, labels);
  }
  const buttons = [...new Set(controls)].filter(
    (button, index, all) => !all.some((other) => other !== button && button.contains(other)),
  );
  const ranking = rankCandidates(
    buttons.map((button, index) =>
      scoreSendButton(button, composer, index, buttons.length, attributes.get(button)?.join(" ")),
    ),
    {
      minScore: 40,
      margin: 20,
    },
  );
  const first = ranking.candidates[0];
  const supported =
    !!first && first.reasons.some((reason) => reason.startsWith("kw+") || reason === "type=submit");
  return {
    ...ranking,
    confident: ranking.confident && supported,
  };
}

export { discoverSendButton };
