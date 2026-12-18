// 不同平台的富文本编辑器处理输入事件的方式不同。清空时需额外核实选区仍在编辑器内。

import { isEditable, buildSelector, OperationError, EDITOR_ERRORS, requireControl } from "./dom.js";
import { throwIfAborted, delay } from "./async.js";

function isTextInput(element) {
  return element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;
}

// Slate 空行里也有文本节点（例如“向千问提问”），必须按 DOM 标记判断，不能按文案删用户文字。
export function editorText(element) {
  if (isTextInput(element)) return element.value;
  if (!element.matches('[data-slate-editor="true"]'))
    return element.innerText ?? element.textContent ?? "";
  const clone = element.cloneNode(true);
  for (const placeholder of clone.querySelectorAll("[data-slate-placeholder]"))
    placeholder.remove();
  for (const sentinel of clone.querySelectorAll("[data-slate-zero-width]")) {
    if (!sentinel.textContent.replace(/[\ufeff\u200b]/g, "")) sentinel.remove();
  }
  // 非文本卡片、@ 提及等属于用户草稿，不能当作空占位。
  if (clone.querySelector('[data-slate-void="true"],[contenteditable="false"],img,video,audio'))
    return "\ufffc";
  return [...clone.childNodes].map((node) => node.textContent).join("\n");
}

function setNativeValue(input, value) {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
}

function dispatchInput(element, text, inputType = "insertText") {
  let event;
  try {
    event = new InputEvent("input", {
      bubbles: true,
      inputType,
      data: text,
    });
  } catch {
    event = new Event("input", {
      bubbles: true,
    });
  }
  element.dispatchEvent(event);
}

function selectContents(element) {
  element.focus();
  if (isTextInput(element)) {
    element.select();
    return;
  }
  const selection = window.getSelection();
  if (selection) {
    try {
      const range = document.createRange();
      const leaves = element.matches('[data-slate-editor="true"]')
        ? element.querySelectorAll("[data-slate-string],[data-slate-zero-width]")
        : [];
      const first = leaves[0]?.firstChild;
      const last = leaves[leaves.length - 1]?.firstChild;
      if (first?.nodeType === Node.TEXT_NODE && last?.nodeType === Node.TEXT_NODE) {
        range.setStart(first, 0);
        range.setEnd(last, last.length);
      } else {
        range.selectNodeContents(element);
      }
      selection.removeAllRanges();
      selection.addRange(range);
    } catch {
      document.execCommand("selectAll");
    }
  }
}

function hasContent(element) {
  return (
    document
      .createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          return node instanceof Element
            ? node.hasAttribute("data-slate-placeholder") ||
              (node.hasAttribute("data-slate-zero-width") &&
                (node.textContent ?? "").replace(/\uFEFF/g, "") === "")
              ? NodeFilter.FILTER_REJECT
              : node.matches(
                    '[contenteditable="false"], img, video, audio, iframe, object, embed, canvas, svg',
                  )
                ? NodeFilter.FILTER_ACCEPT
                : NodeFilter.FILTER_SKIP
            : node.textContent
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_SKIP;
        },
      })
      .nextNode() !== null
  );
}

async function clearEditor(element, signal) {
  selectContents(element);
  const wasEmpty = !hasContent(element);
  await delay(0, signal);
  requireControl(element, "Composer", EDITOR_ERRORS);
  const selection = window.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !element.contains(range.startContainer) || !element.contains(range.endContainer)) {
    throw new OperationError("Composer selection is unavailable for clearing");
  }
  if (wasEmpty && !hasContent(element)) {
    return;
  }
  if (range.collapsed) {
    throw new OperationError("Composer selection changed before clearing");
  }
  const targetRanges =
    typeof StaticRange == "function"
      ? [
          new StaticRange({
            startContainer: range.startContainer,
            startOffset: range.startOffset,
            endContainer: range.endContainer,
            endOffset: range.endOffset,
          }),
        ]
      : [];
  const event = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    composed: true,
    inputType: "deleteContentBackward",
    targetRanges,
  });
  if (element.dispatchEvent(event) && !document.execCommand("delete")) {
    throw new OperationError("Composer clear operation could not be dispatched");
  }
}

const inputMethods = {
  execCommand(element, text) {
    selectContents(element);
    document.execCommand("insertText", false, text);
  },
  async paste(element, text, signal) {
    selectContents(element);
    await delay(0, signal);
    if (element.matches('[data-slate-editor="true"]')) {
      await delay(0, signal);
      requireControl(element, "Composer", EDITOR_ERRORS);
    }
    const transfer = new DataTransfer();
    transfer.setData("text/plain", text);
    const event = new ClipboardEvent("paste", {
      clipboardData: transfer,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    const clipboard = (event.wrappedJSObject ?? event).clipboardData;
    if (!clipboard) {
      throw new OperationError("Paste clipboard data is unavailable");
    }
    clipboard.setData("text/plain", text);
    if (clipboard.getData("text/plain") !== text) {
      throw new OperationError("Paste clipboard data could not be populated");
    }
    element.dispatchEvent(event);
  },
  text(element, text) {
    selectContents(element);
    if (isTextInput(element)) {
      setNativeValue(element, text);
    } else {
      element.innerText = text;
    }
    dispatchInput(element, text);
  },
  input(element, text) {
    selectContents(element);
    if (isTextInput(element)) {
      setNativeValue(element, text);
    } else {
      Object.assign(element, {
        value: text,
      });
      element.innerText = text;
    }
    dispatchInput(element, text);
  },
  async pasteAndText(element, text, signal) {
    await inputMethods.paste(element, text, signal);
    await delay(100, signal);
    inputMethods.text(element, text);
  },
};

function inferInputMethod(element) {
  return element.matches('[data-slate-editor="true"], [data-lexical-editor="true"]')
    ? "paste"
    : isTextInput(element)
      ? "input"
      : "editContext" in element && element.editContext != null
        ? "paste"
        : "execCommand";
}

async function fillEditor(element, text, preferred, signal) {
  throwIfAborted(signal);
  requireControl(element, "Composer", EDITOR_ERRORS);
  if (!isEditable(element)) {
    throw new OperationError("Composer is not editable");
  }
  const method = preferred ?? inferInputMethod(element);
  if (!inputMethods[method]) {
    throw Error(`Unknown input method: ${method}`);
  }
  const appliedMethod = text === "" ? (isTextInput(element) ? "input" : "delete") : method;
  const selector = buildSelector(element);
  if (text === "" && isTextInput(element)) {
    selectContents(element);
    setNativeValue(element, "");
    dispatchInput(element, null, "deleteContentBackward");
  } else {
    if (text === "") {
      await clearEditor(element, signal);
    } else {
      await inputMethods[method](element, text, signal);
    }
  }
  return {
    status: "executed",
    method: appliedMethod,
    target: selector,
  };
}

export { fillEditor };
