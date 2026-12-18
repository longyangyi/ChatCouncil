// 给候选滚动容器评分，优先选择覆盖聊天内容的区域，排除侧栏与代码块。

const SAMPLE_POINTS = [
  {
    x: 0.5,
    y: 0.36,
    weight: 2.2,
  },
  {
    x: 0.5,
    y: 0.5,
    weight: 2.8,
  },
  {
    x: 0.38,
    y: 0.5,
    weight: 1.3,
  },
  {
    x: 0.62,
    y: 0.5,
    weight: 1.3,
  },
  {
    x: 0.5,
    y: 0.64,
    weight: 1.1,
  },
  {
    x: 0.38,
    y: 0.36,
    weight: 0.7,
  },
  {
    x: 0.62,
    y: 0.36,
    weight: 0.7,
  },
  {
    x: 0.38,
    y: 0.64,
    weight: 0.7,
  },
  {
    x: 0.62,
    y: 0.64,
    weight: 0.7,
  },
];
const SAMPLE_WEIGHT = SAMPLE_POINTS.reduce((sum, point) => sum + point.weight, 0);
const CHAT_TOKENS = new Set([
  "chat",
  "conversation",
  "message",
  "messages",
  "thread",
  "feed",
  "content",
  "main",
  "transcript",
  "assistant",
  "prompt",
]);
const EXCLUDED_TOKENS = new Set([
  "sidebar",
  "aside",
  "nav",
  "drawer",
  "menu",
  "toolbar",
  "header",
  "footer",
  "banner",
  "modal",
  "dialog",
  "popup",
  "sheet",
  "tablist",
  "listbox",
  "complementary",
  "code",
  "pre",
  "codeblock",
  "highlight",
  "syntax",
  "hljs",
  "prism",
]);
const SHELL_TOKENS = new Set(["layout", "wrapper", "shell", "root", "page"]);

function chooseScroller(elements) {
  if (elements.length === 0) {
    return null;
  }
  const viewport = viewportMetrics();
  const measurements = new Map();
  elements.forEach((element) => {
    const measurement = measureScroller(element, viewport);
    if (measurement) {
      measurements.set(element, measurement);
    }
  });
  if (measurements.size === 0) {
    return null;
  }
  sampleHits(measurements, viewport);
  const all = Array.from(measurements.values());
  const large = all.filter(isLargeEnough);
  const candidates = large.length > 0 ? large : all;
  candidates.forEach((candidate) => {
    candidate.finalScore = scoreScroller(candidate);
  });
  candidates.sort((left, right) => right.finalScore - left.finalScore);
  return chooseNestedScroller(candidates)?.element ?? null;
}

function viewportMetrics() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return {
    width,
    height,
    area: width * height,
    centerX: width / 2,
    centerY: height / 2,
  };
}

function measureScroller(element, viewport) {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const visible = intersectViewport(rect, viewport);
  if (!visible) {
    return null;
  }
  const area = visible.width * visible.height;
  const widthRatio = visible.width / viewport.width;
  const heightRatio = visible.height / viewport.height;
  const areaRatio = area / viewport.area;
  const widthScore = scoreRatio(widthRatio, 0.42, 1);
  const heightScore = scoreRatio(heightRatio, 0.28, 1);
  const coverageScore = scoreRatio(areaRatio, 0.2, 0.95);
  const centerX = visible.left + visible.width / 2;
  const centerY = visible.top + visible.height / 2;
  const offsetX = Math.abs(centerX - viewport.centerX) / viewport.width;
  const offsetY = Math.abs(centerY - viewport.centerY) / viewport.height;
  const centerScore = clamp(1 - Math.hypot(offsetX * 1.35, offsetY), 0, 1);
  const tokens = elementTokens(element);
  return {
    element,
    rect,
    tokenSet: tokens,
    visibleWidthRatio: widthRatio,
    visibleHeightRatio: heightRatio,
    visibleAreaRatio: areaRatio,
    centerDistanceScore: centerScore,
    widthScore,
    heightScore,
    coverageScore,
    scrollIntentScore: scrollIntent(element),
    semanticScore: semanticScore(element, tokens),
    shellPenalty: shellPenalty(tokens, widthRatio, heightRatio, offsetX, offsetY),
    contentElementPenalty: contentPenalty(element),
    depthScore: Math.min(elementDepth(element) / 18, 1),
    pointHits: 0,
    directHits: 0,
    finalScore: 0,
  };
}

function intersectViewport(rect, viewport) {
  const left = Math.max(rect.left, 0);
  const top = Math.max(rect.top, 0);
  const right = Math.min(rect.right, viewport.width);
  const bottom = Math.min(rect.bottom, viewport.height);
  return right <= left || bottom <= top
    ? null
    : {
        left,
        top,
        width: right - left,
        height: bottom - top,
      };
}

function scoreRatio(ratio, min, max) {
  return ratio <= 0
    ? 0
    : ratio < min
      ? clamp(ratio / min, 0, 1)
      : ratio <= max
        ? 1
        : clamp(1 - (ratio - max) / Math.max(max, 0.01), 0.35, 1);
}

function scrollIntent(element) {
  const distance = Math.max(element.scrollHeight - element.clientHeight, 0);
  return distance > 48 ? 1 : distance > 0 ? 0.5 : 0;
}

function semanticScore(element, tokens) {
  let score = 0;
  tokens.forEach((token) => {
    if (CHAT_TOKENS.has(token)) {
      score += 0.12;
    }
    if (EXCLUDED_TOKENS.has(token)) {
      score -= 0.18;
    }
  });
  const role = (element.getAttribute("role") || "").toLowerCase();
  if (role === "main" || role === "feed" || role === "log") {
    score += 0.18;
  }
  if (role === "complementary" || role === "dialog" || role === "menu" || role === "listbox") {
    score -= 0.24;
  }
  return clamp(score, -0.6, 0.6);
}

function shellPenalty(tokens, widthRatio, heightRatio, offsetX, offsetY) {
  let penalty = 0;
  if (widthRatio > 0.96 && heightRatio > 0.96) {
    penalty += 0.2;
  }
  if (widthRatio < 0.34 && offsetX > 0.16) {
    penalty += 0.45;
  }
  if (heightRatio < 0.22 && offsetY > 0.16) {
    penalty += 0.35;
  }
  for (const token of tokens) {
    if (SHELL_TOKENS.has(token)) {
      penalty += 0.15;
      break;
    }
  }
  return clamp(penalty, 0, 0.8);
}

function contentPenalty(element) {
  const tag = element.tagName;
  return tag === "PRE" || tag === "CODE"
    ? 0.6
    : tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "NAV" ||
        tag === "ASIDE" ||
        tag === "HEADER" ||
        tag === "FOOTER" ||
        element.isContentEditable
      ? 1
      : 0;
}

function elementTokens(element) {
  return new Set(
    [
      element.tagName,
      element.getAttribute("id") || "",
      element.getAttribute("class") || "",
      element.getAttribute("role") || "",
      element.getAttribute("aria-label") || "",
      element.getAttribute("data-testid") || "",
    ]
      .join(" ")
      .toLowerCase()
      .split(/[\s\-_./]+/)
      .filter(Boolean),
  );
}

function elementDepth(element) {
  let depth = 0;
  let node = element;
  while (node) {
    depth += 1;
    node = parentElement(node);
  }
  return depth;
}

function parentElement(node) {
  return node.parentElement;
}

function sampleHits(measurements, viewport) {
  SAMPLE_POINTS.forEach((point) => {
    const x = clamp(Math.round(viewport.width * point.x), 0, viewport.width - 1);
    const y = clamp(Math.round(viewport.height * point.y), 0, viewport.height - 1);
    let element = document.elementFromPoint(x, y);
    let depth = 0;
    while (element) {
      const candidate = measurements.get(element);
      if (candidate) {
        const weight = depth === 0 ? 1 : depth === 1 ? 0.45 : 0.18;
        candidate.pointHits += point.weight * weight;
        if (depth === 0) {
          candidate.directHits += 1;
        }
        depth += 1;
      }
      element = parentElement(element);
    }
  });
}

function isLargeEnough(candidate) {
  return candidate.visibleWidthRatio >= 0.18 && candidate.visibleHeightRatio >= 0.18;
}

function scoreScroller(candidate) {
  const pointScore = clamp(candidate.pointHits / SAMPLE_WEIGHT, 0, 1.2);
  const directScore = clamp(candidate.directHits / 3, 0, 1);
  return (
    pointScore * 0.38 +
    directScore * 0.08 +
    candidate.coverageScore * 0.18 +
    candidate.widthScore * 0.09 +
    candidate.heightScore * 0.08 +
    candidate.centerDistanceScore * 0.08 +
    candidate.scrollIntentScore * 0.05 +
    candidate.depthScore * 0.04 +
    candidate.semanticScore * 0.1 -
    candidate.shellPenalty * 0.12 -
    candidate.contentElementPenalty
  );
}

function chooseNestedScroller(candidates) {
  let best = candidates[0];
  for (let index = 1; index < Math.min(candidates.length, 8); index++) {
    const next = candidates[index];
    if (best.finalScore - next.finalScore > 0.2) {
      break;
    }
    if (best.element.contains(next.element)) {
      if (preferChild(next, best)) {
        best = next;
      }
    } else {
      if (next.element.contains(best.element)) {
        if (!preferChild(best, next)) {
          best = next;
        }
      }
    }
  }
  return best;
}

function preferChild(child, parent) {
  return (
    (child.pointHits >= parent.pointHits * 0.8 && child.visibleAreaRatio >= 0.16) ||
    (parent.visibleWidthRatio > 0.94 && parent.visibleHeightRatio > 0.94 && child.pointHits > 0) ||
    (child.semanticScore > parent.semanticScore + 0.18 &&
      child.pointHits >= parent.pointHits * 0.6) ||
    (child.directHits >= parent.directHits &&
      child.visibleWidthRatio >= 0.35 &&
      child.visibleHeightRatio >= 0.22)
  );
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function hasVerticalScroll(style) {
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity) === 0
  ) {
    return false;
  }
  const overflow = style.overflowY;
  return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

function scrollCandidates() {
  const candidates = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode(element) {
      const tag = element.tagName;
      return tag === "PRE" ||
        tag === "CODE" ||
        tag === "SCRIPT" ||
        tag === "STYLE" ||
        tag === "NOSCRIPT" ||
        tag === "NAV" ||
        tag === "ASIDE" ||
        tag === "HEADER" ||
        tag === "FOOTER"
        ? NodeFilter.FILTER_REJECT
        : tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
          ? NodeFilter.FILTER_SKIP
          : NodeFilter.FILTER_ACCEPT;
    },
  });
  let node = walker.nextNode();
  while (node) {
    if (node instanceof HTMLElement && hasVerticalScroll(window.getComputedStyle(node))) {
      const rect = node.getBoundingClientRect();
      const distance = node.scrollHeight - node.clientHeight;
      if (
        !node.isContentEditable &&
        rect.height >= Math.min(160, window.innerHeight * 0.18) &&
        distance > Math.max(24, node.clientHeight * 0.02)
      ) {
        candidates.push(node);
      }
    }
    node = walker.nextNode();
  }
  return candidates;
}

function detectScroller() {
  return chooseScroller(scrollCandidates()) || document.documentElement;
}

export { detectScroller };
