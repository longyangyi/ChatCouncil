// Gemini 会在文件预览与模型切换时重新创建 Quill。每次写入前重新定位当前编辑器，
// 仅对本轮同名附件的空白编辑器补写文字，不再次上传，也不改动其他草稿。
import { delay, throwIfAborted, waitFor } from "./async.js";
import { isDisabled, isEditable, isVisible, OperationError } from "./dom.js";
import { fillEditor } from "./editor.js";
import { draftText } from "./attach.js";
import { geminiSendTarget } from "./document-sites.js";

export function createGeminiWriter({
  getInput,
  monitor,
  text,
  changed,
  signal,
  deadline,
  onEditor,
}) {
  let attempts = 0;
  const synchronized = new WeakSet();
  const remaining = () => Math.max(0, (deadline ?? Date.now() + 30000) - Date.now() - 200);
  const ready = () => {
    const input = getInput();
    return input.isConnected &&
      isVisible(input) &&
      isEditable(input) &&
      !isDisabled(input) &&
      !input.matches(".ql-clipboard,[aria-hidden=true]")
      ? input
      : null;
  };
  return async function write() {
    const before = Date.now();
    const found = await waitFor(
      () => {
        const error = monitor.failureCode();
        if (error === "upload_rejected" || error === "upload_duplicate") return { error };
        if (!monitor.hasNewCards()) return null;
        // 文件卡片的进度与编辑器会分别刷新，不能等待必须先填文字才启用的发送按钮。
        if (error === "upload_pending" && Date.now() - before < 1300) return null;
        const input = ready();
        return input && { input };
      },
      { timeout: Math.min(30000, remaining()), signal },
    );
    throwIfAborted(signal);
    if (found?.error || !found)
      throw new OperationError("文档预览未建立", found?.error ?? monitor.failureCode());
    while (true) {
      throwIfAborted(signal);
      if (changed()) throw new OperationError("保留用户正在编辑的文字", "draft_not_empty");
      const input = await waitFor(ready, { timeout: Math.min(3000, remaining()), signal });
      throwIfAborted(signal);
      if (!input) throw new OperationError("未找到可用的 Gemini 输入框", "editor_not_found");
      onEditor(input);
      if (!monitor.hasNewCards()) throw new OperationError("本轮附件已变化", monitor.failureCode());
      const value = draftText(input);
      if (value === text.trim()) {
        // Quill 可能已显示文字，Angular 仍按空输入渲染按钮。只同步一次输入状态，不追加文字。
        const target = geminiSendTarget(input);
        if (
          input.matches(".ql-editor") &&
          !synchronized.has(input) &&
          !target.button &&
          !target.blocked &&
          !target.ambiguous
        ) {
          synchronized.add(input);
          input.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              composed: true,
              inputType: "insertText",
              data: null,
            }),
          );
          await delay(160, signal);
          continue;
        }
        return { status: "executed", method: "gemini" };
      }
      if (value || changed()) throw new OperationError("已有其他文字，未改写", "draft_not_empty");
      if (attempts >= 4 || remaining() < 160)
        throw new OperationError("Gemini 未保留本轮指令", "editor_reset");
      const method = ["execCommand", "execCommand", "paste", "text"][attempts++];
      await fillEditor(input, text, method, signal);
      await delay(260, signal);
    }
  };
}

// 文件完成与工具栏切换并不同步。等待同一编辑器和唯一可用的发送目标稳定后再作提交决定。
// 当点击已触发时，后续确认由上层处理；这里不会再按 Enter 或重传附件。
export async function waitForGeminiSubmit({
  getInput,
  verifyText,
  changed,
  monitor,
  text,
  signal,
  deadline,
}) {
  const start = Date.now();
  const until = Math.min(deadline ? deadline - 250 : Infinity, start + 30000);
  let editor, button;
  let since = start;
  let sawControl = false;
  let status;
  while (Date.now() < until) {
    throwIfAborted(signal);
    if (changed()) throw new OperationError("用户已修改输入框", "draft_not_empty");
    let current;
    try {
      current = getInput();
    } catch (error) {
      if (error?.detail !== "editor_not_found") throw error;
    }
    if (!current || !isEditable(current) || !isVisible(current) || isDisabled(current)) {
      editor = undefined;
      await delay(100, signal);
      continue;
    }
    if (draftText(current) !== text.trim()) {
      await verifyText();
      editor = undefined;
      continue;
    }
    status = geminiSendTarget(current);
    if (status.blocked) throw new OperationError("Gemini 仍在生成回复", "button_disabled");
    sawControl ||= !!(status.button || status.ambiguous || status.disabled);
    if (current !== editor || status.button !== button) {
      editor = current;
      button = status.button;
      since = Date.now();
    }
    const stable = Date.now() - since;
    const keyboard =
      !sawControl &&
      stable >= 4200 &&
      current.matches('.ql-editor[contenteditable=true][enterkeyhint="send" i]');
    if (!sawControl && !keyboard && stable >= 6000) break;
    if ((button && stable >= 180) || keyboard) {
      if (monitor.stillReady()) return { editor, button, method: button ? "click" : "enter" };
      // 重绘时附件可能经历短暂的“不可见”。重新观察稳定状态，绝不沿用旧确认。
      const again = await monitor.wait(
        { timeout: Math.max(0, Math.min(3500, until - Date.now())), stableMs: 500 },
        signal,
      );
      throwIfAborted(signal);
      if (!again.ok) throw new OperationError("提交前附件不可用", monitor.failureCode());
      editor = undefined;
      continue;
    }
    await delay(100, signal);
  }
  throwIfAborted(signal);
  if (!editor) throw new OperationError("Gemini 输入框暂不可用", "editor_not_found");
  throw new OperationError(
    "未找到唯一可用的发送按钮",
    status?.disabled ? "button_disabled" : "button_not_found",
  );
}
