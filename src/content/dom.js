// 平台配置可以指定多个候选选择器。排查适配问题时，buildSelector 生成的选择器用于诊断报告。

function toSelectorList(selector) {
  if (typeof selector == "string") {
    const trimmed = selector.trim();
    return trimmed ? [trimmed] : [];
  }
  return Array.isArray(selector)
    ? selector
        .filter((item) => typeof item == "string" && item.trim() !== "")
        .map((item) => item.trim())
    : [];
}

function normalizeSelector(selector) {
  if (selector == null) {
    return null;
  }
  if (typeof selector == "string" || Array.isArray(selector)) {
    const selectors = toSelectorList(selector);
    return selectors.length
      ? {
          selectors,
        }
      : null;
  }
  if (typeof selector == "object") {
    const options = selector;
    const selectors = toSelectorList(options.selector);
    return selectors.length
      ? {
          selectors,
          root:
            typeof options.root == "string" && options.root.trim()
              ? options.root.trim()
              : undefined,
          index:
            options.index === "last" || typeof options.index == "number"
              ? options.index
              : undefined,
          closest:
            typeof options.closest == "string" && options.closest.trim()
              ? options.closest.trim()
              : undefined,
        }
      : null;
  }
  return null;
}

function hasSelector(selector) {
  return normalizeSelector(selector) !== null;
}

function queryElements(root, selector) {
  try {
    return Array.from(root.querySelectorAll(selector)).filter(
      (element) => element instanceof HTMLElement,
    );
  } catch (error) {
    console.warn("[AI评审团] Invalid selector:", selector, error);
    return [];
  }
}

function findAllElements(selector, root = document) {
  const spec = normalizeSelector(selector);
  if (!spec) {
    return [];
  }
  let scope = root;
  if (spec.root) {
    const rootElement = queryElements(root, spec.root)[0];
    if (!rootElement) {
      return [];
    }
    scope = rootElement;
  }
  let matches = [];
  for (const candidate of spec.selectors) {
    matches = queryElements(scope, candidate);
    if (matches.length) {
      break;
    }
  }
  if (!matches.length) {
    return [];
  }
  if (spec.index !== undefined) {
    const selected = spec.index === "last" ? matches[matches.length - 1] : matches[spec.index];
    matches = selected ? [selected] : [];
  }
  if (spec.closest) {
    const closest = spec.closest;
    matches = matches
      .map((element) => {
        try {
          return element.closest(closest);
        } catch {
          return null;
        }
      })
      .filter((element) => element instanceof HTMLElement);
  }
  return matches;
}

function findElement(selector, root = document) {
  return findAllElements(selector, root)[0] ?? null;
}

function describeSelector(selector) {
  const spec = normalizeSelector(selector);
  if (!spec) {
    return "";
  }
  const parts = [spec.selectors.join(" | ")];
  if (spec.root) {
    parts.unshift(`${spec.root} >>`);
  }
  if (spec.index !== undefined) {
    parts.push(`[${spec.index}]`);
  }
  if (spec.closest) {
    parts.push(`^ ${spec.closest}`);
  }
  return parts.join(" ");
}

function isVisible(element) {
  if (!(element instanceof HTMLElement) || !element.isConnected) {
    return false;
  }
  const checkVisibility = element.checkVisibility;
  if (typeof checkVisibility == "function") {
    try {
      if (
        !checkVisibility.call(element, {
          checkOpacity: true,
          checkVisibilityCSS: true,
        })
      ) {
        return false;
      }
    } catch {}
  }
  const style = window.getComputedStyle(element);
  if (
    style.display === "none" ||
    style.visibility === "hidden" ||
    parseFloat(style.opacity) === 0
  ) {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isDisabled(element, { ignorePointerEvents = false } = {}) {
  const control = element;
  if (
    control.disabled ||
    control.hasAttribute("disabled") ||
    control.getAttribute("aria-disabled") === "true" ||
    control.getAttribute("aria-busy") === "true" ||
    Array.from(element.classList).some(
      (className) =>
        !className.includes(":") &&
        !/^mat-(?:mdc-)?tooltip-disabled$/.test(className) &&
        /(?:^|[-_])(disabled|loading|pending|sending)(?:$|[-_])/i.test(className),
    )
  ) {
    return true;
  }
  try {
    if (element.matches(":disabled")) {
      return true;
    }
  } catch {}
  return (
    !ignorePointerEvents &&
    element instanceof HTMLElement &&
    window.getComputedStyle(element).pointerEvents === "none"
  );
}

function isEditable(element) {
  if (element.getAttribute("aria-readonly") === "true") {
    return false;
  }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    return !element.readOnly;
  }
  const editable = element.getAttribute("contenteditable");
  return editable !== null && editable.toLowerCase() !== "false";
}

function normalizeText(text) {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function rectCenter(rect) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function centerDistance(first, second) {
  const start = rectCenter(first.getBoundingClientRect());
  const end = rectCenter(second.getBoundingClientRect());
  return Math.hypot(start.x - end.x, start.y - end.y);
}

function treeDistance(first, second) {
  const distances = new Map();
  let current = first;
  let depth = 0;
  while (current) {
    distances.set(current, depth++);
    current = current.parentElement;
  }
  for (current = second, depth = 0; current;) {
    const otherDepth = distances.get(current);
    if (otherDepth !== undefined) {
      return otherDepth + depth;
    }
    depth++;
    current = current.parentElement;
  }
  return 2 ** 53 - 1;
}

function hasMatchingAncestor(element, matches, maxDepth = 50) {
  let ancestor = element.parentElement;
  let depth = 0;
  while (ancestor && depth < maxDepth) {
    if (matches(ancestor)) {
      return true;
    }
    ancestor = ancestor.parentElement;
    depth++;
  }
  return false;
}

function composerRegion(element) {
  const form = element.closest("form");
  if (
    form instanceof HTMLElement &&
    form.getBoundingClientRect().height <= window.innerHeight * 0.7
  ) {
    return form;
  }
  let current = element.parentElement;
  let region = element.parentElement ?? element;
  let depth = 0;
  while (
    current &&
    current !== document.body &&
    depth < 6 &&
    !(
      current.getBoundingClientRect().height > window.innerHeight * 0.6 ||
      ((region = current),
      current.querySelectorAll('button, [role="button"], input[type="file"]').length >= 2)
    )
  ) {
    current = current.parentElement;
    depth++;
  }
  return region;
}

const CONTROL_ATTRIBUTES = [
  "id",
  "name",
  "class",
  "role",
  "type",
  "title",
  "placeholder",
  "aria-label",
  "aria-placeholder",
  "data-placeholder",
  "data-testid",
  "data-test-id",
  "data-id",
  "data-label",
  "data-name",
];

function describeControl(element, includeText = false) {
  const attributes = [];
  for (const name of CONTROL_ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (value) {
      attributes.push(value);
    }
  }
  if (includeText) {
    attributes.push((element.textContent || "").slice(0, 80));
  }
  return attributes
    .join(" ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

function countKeywords(text, keywords) {
  let count = 0;
  for (const keyword of keywords) {
    const lower = keyword.toLowerCase();
    if (/^[a-z0-9][a-z0-9-]*$/i.test(lower)) {
      const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(text)) {
        count++;
      }
    } else {
      if (text.includes(lower)) {
        count++;
      }
    }
  }
  return count;
}

function escapeIdentifier(value) {
  return typeof CSS !== "undefined" && typeof CSS.escape == "function"
    ? CSS.escape(value)
    : value.replace(/([^\w-])/g, "\\$1");
}

function isStableIdentifier(value) {
  return !(
    value.length < 2 ||
    value.length > 40 ||
    /\d{3,}/.test(value) ||
    /^(css|sc|jss|emotion|chakra|mui|_)[-_]/i.test(value) ||
    (/[a-z][A-Z0-9]{5,}/.test(value) && !/[-_]/.test(value))
  );
}

function selectorSegment(element) {
  const tag = element.tagName.toLowerCase();
  const id = element.getAttribute("id");
  if (id && isStableIdentifier(id)) {
    return `${tag}#${escapeIdentifier(id)}`;
  }
  for (const attribute of ["data-testid", "data-test-id", "aria-label", "name", "placeholder"]) {
    const value = element.getAttribute(attribute);
    if (value && value.length <= 60) {
      return `${tag}[${attribute}="${value.replace(/"/g, '\\"')}"]`;
    }
  }
  const classes = Array.from(element.classList).filter(isStableIdentifier).slice(0, 2);
  if (classes.length) {
    return `${tag}.${classes.map(escapeIdentifier).join(".")}`;
  }
  const type = element.getAttribute("type");
  return type ? `${tag}[type="${type}"]` : tag;
}

function matchesOnly(selector, element) {
  try {
    const matches = document.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

function buildSelector(element) {
  if (!element) {
    return "";
  }
  let selector = selectorSegment(element);
  if (matchesOnly(selector, element)) {
    return selector;
  }
  let parent = element.parentElement;
  let depth = 0;
  while (parent && parent !== document.body && depth < 4) {
    selector = `${selectorSegment(parent)} ${selector}`;
    if (matchesOnly(selector, element)) {
      return selector;
    }
    parent = parent.parentElement;
    depth++;
  }
  const container = element.parentElement;
  if (container) {
    const index = Array.from(container.children)
      .filter((sibling) => sibling.tagName === element.tagName)
      .indexOf(element);
    if (index >= 0) {
      const candidate = `${selectorSegment(container)} > ${element.tagName.toLowerCase()}:nth-of-type(${index + 1})`;
      if (matchesOnly(candidate, element)) {
        return candidate;
      }
    }
  }
  return selector;
}

const OperationError = class extends Error {
  detail;
  constructor(message, detail) {
    super(message);
    this.detail = detail;
  }
};
const EDITOR_ERRORS = {
  missing: "editor_not_found",
  unavailable: "editor_not_found",
};

function requireControl(element, label, details) {
  if (!element) {
    throw new OperationError(`${label} is missing`, details?.missing);
  }
  const reason = element.isConnected
    ? isVisible(element)
      ? isDisabled(element)
        ? "disabled"
        : null
      : "hidden"
    : "detached";
  if (reason) {
    throw new OperationError(
      `${label} is ${reason}: ${buildSelector(element)}`,
      details?.unavailable,
    );
  }
  return element;
}

export {
  hasSelector,
  findAllElements,
  findElement,
  describeSelector,
  isVisible,
  isDisabled,
  isEditable,
  normalizeText,
  rectCenter,
  centerDistance,
  treeDistance,
  hasMatchingAncestor,
  composerRegion,
  describeControl,
  countKeywords,
  buildSelector,
  OperationError,
  EDITOR_ERRORS,
  requireControl,
};
