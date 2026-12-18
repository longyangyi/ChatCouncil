// 长截图会暂时移动滚动位置、隐藏遮挡元素。结束或卸载时还原原先的样式和位置。

import { delay as sleep } from "../shared/environment.js";
import { measureElement as getElementPosition } from "../shared/platform-state.js";
import { hasSelector, findElement } from "./dom.js";
import { detectScroller } from "./scroll-container.js";

function findPositionedAncestor(element) {
  let parent = element.parentElement;
  while (parent) {
    const position = window.getComputedStyle(parent).position;
    if (
      position === "relative" ||
      position === "absolute" ||
      position === "fixed" ||
      position === "sticky"
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return document.body;
}

let captureSession = null;

function collectOutsideElements(container) {
  const outside = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode(element) {
      const tag = element.tagName;
      return tag === "SCRIPT" || tag === "NOSCRIPT" || tag === "STYLE"
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  let node = walker.nextNode();
  while (node) {
    const element = node;
    if (!element.contains(container)) {
      if (container.contains(element)) {
        const position = window.getComputedStyle(element).position;
        if (position === "absolute") {
          if (!container.contains(findPositionedAncestor(element))) {
            outside.push(element);
          }
        } else {
          if (position === "fixed" || position === "sticky") {
            outside.push(element);
          }
        }
      } else {
        outside.push(element);
      }
    }
    node = walker.nextNode();
  }
  return outside;
}

function outermostElements(elements) {
  const included = new Set();
  const roots = [];
  for (const element of elements) {
    let parent = element.parentElement;
    let nested = false;
    while (parent) {
      if (included.has(parent)) {
        nested = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (!nested) {
      included.add(element);
      roots.push(element);
    }
  }
  return roots;
}

async function startCapture(config) {
  endCapture();
  const container = hasSelector(config?.scrollContainerSelector)
    ? findElement(config?.scrollContainerSelector)
    : detectScroller();
  if (!container) {
    return null;
  }
  const dimensions = getElementPosition(container);
  if (dimensions.scrollHeight === 0 || dimensions.scrollWidth === 0) {
    return null;
  }
  captureSession = {
    scrollContainer: container,
    containerPosition: dimensions,
    scrollPosition: {
      left: container.scrollLeft,
      top: container.scrollTop,
    },
    reverseScrollY: window.getComputedStyle(container).flexDirection === "column-reverse",
    hiddenElementMap: new Map(),
  };
  scrollCapture({
    left: 0,
    top: 0,
  });
  await sleep(500);
  const outside = outermostElements(collectOutsideElements(container));
  for (const element of outside) {
    const style = element.getAttribute("style") || "";
    captureSession.hiddenElementMap.set(element, style);
    element.setAttribute("style", `${style};visibility:hidden!important;opacity:0!important;`);
  }
  await sleep(500);
  return dimensions;
}

function scrollCapture(position) {
  if (!captureSession) {
    throw Error("Capture not initialized");
  }
  const {
    scrollContainer: container,
    containerPosition: dimensions,
    reverseScrollY,
  } = captureSession;
  const offset = reverseScrollY ? dimensions.scrollHeight - dimensions.clientHeight : 0;
  container.scrollTo({
    left: position.left,
    top: position.top - offset,
    behavior: "instant",
  });
  return {
    left: container.scrollLeft,
    top: container.scrollTop + offset,
  };
}

function endCapture() {
  if (!captureSession) {
    return;
  }
  const {
    scrollContainer: container,
    scrollPosition: position,
    hiddenElementMap: savedStyles,
  } = captureSession;
  try {
    container.scrollTo({
      left: position.left,
      top: position.top,
      behavior: "instant",
    });
  } catch (error) {
    console.warn("[AI评审团] Failed to restore scroll position after capture:", error);
  }
  savedStyles.forEach((style, element) => {
    try {
      element.setAttribute("style", style);
    } catch (error) {
      console.warn("[AI评审团] Failed to restore hidden element after capture:", error);
    }
  });
  captureSession = null;
}

export { startCapture, scrollCapture, endCapture };
