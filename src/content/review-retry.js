// 仅记录这个页面最新一次由扩展写入的评审草稿。UI 传来的名称和文字只是线索，不能单独授权删除。
import { OperationError, isDisabled } from "./dom.js";
import { editorText } from "./editor.js";
import { throwIfAborted, waitFor, delay } from "./async.js";
import {
  reviewCard,
  hasDraftAttachments,
  hasReviewLeftovers,
  markReviewFiles,
} from "./required-attachments.js";

const PACKET = /^(review|final)-[a-f0-9]{12}\.txt$/i;
const used = new Set();
let previous;
const refuse = () => {
  throw new OperationError(
    "请在原会话手动检查并移除残留的互评附件和指令，再重试。",
    "upload_cleanup_required",
  );
};

function dispose() {
  previous?.listeners.abort();
  previous = undefined;
}

export function rememberReviewDraft(editor, file, prompt, picker, assignedFiles, changed) {
  dispose();
  if (!editor?.isConnected || !PACKET.test(file?.name) || !prompt || changed) return;
  const card = reviewCard(editor, file.name);
  const assigned = picker?.files?.length === 1 ? picker.files[0] : null;
  const ownsFile =
    assignedFiles.length === 1 &&
    assigned === assignedFiles[0] &&
    assigned?.name === file.name &&
    assigned.size === file.buffer.byteLength;
  const ownsText = editorText(editor) === prompt;
  if (!card && !ownsFile && !ownsText) return;
  const listeners = new AbortController();
  const draft = {
    filename: file.name,
    prompt,
    href: location.href,
    listeners,
    ownsText,
    editor: new WeakRef(editor),
    card: card ? new WeakRef(card) : null,
    picker: ownsFile ? new WeakRef(picker) : null,
    file: ownsFile ? new WeakRef(assigned) : null,
    removalAttempted: false,
    edited: false,
  };
  previous = draft;
  // 即便用户把文字改回相同内容，也不能误把用户的新草稿视为扩展的草稿。
  const invalidate = (event) => {
    if (
      event.isTrusted &&
      (event.target === draft.editor.deref() || event.target === draft.picker?.deref())
    ) {
      draft.edited = true;
    }
  };
  for (const type of ["beforeinput", "input", "change"]) {
    document.addEventListener(type, invalidate, { capture: true, signal: listeners.signal });
  }
}

function removalControl(card, filename) {
  const controls = [
    ...card.querySelectorAll(
      'button,[role=button],.upload-card__remove,[class*="FileList_inputFileListItemClose__"]',
    ),
  ].filter((node) => {
    if (
      !(node instanceof HTMLElement) ||
      isDisabled(node) ||
      node.closest(
        "a[href],[hidden],[inert],[aria-hidden=true],[role=menu],article,[role=log],[data-message-author-role]",
      ) ||
      node.hasAttribute("formaction") ||
      (node.form && node.type !== "button")
    )
      return false;
    const style = getComputedStyle(node);
    if (!node.getClientRects().length || style.visibility === "hidden") return false;
    const labels = [
      node.getAttribute("aria-label"),
      node.title,
      node.getAttribute("data-testid"),
      node.textContent,
    ]
      .filter(Boolean)
      .map((value) => value.toLowerCase().replace(filename.toLowerCase(), "").trim());
    if (
      labels.some((value) =>
        /全部|所有|清空|会话|聊天|重试|重传|发送|上传|提交|send|submit|retry|reset|clear|remove all|delete all|conversation/i.test(
          value,
        ),
      )
    )
      return false;
    const specific = node.matches(
      '.upload-card__remove,[class*="FileList_inputFileListItemClose__"]',
    );
    const labelMatches = labels.some((value) =>
      /^(?:(?:移除|删除|刪除)(?:附件|文件|檔案)?|(?:remove|delete)(?:[-_ ](?:attachment|file|upload))?)\s*[:：]?$/i.test(
        value,
      ),
    );
    return specific || (labelMatches && Number(style.opacity) > 0);
  });
  // 不点击相邻的全局清除按钮、重传、发送或无法唯一定位的“叉号”。
  return controls.length === 1 ? controls[0] : null;
}

export async function cleanReviewDraft(editor, retryOf, nextFile, signal) {
  throwIfAborted(signal);
  const filename = retryOf?.filename;
  const expected = retryOf?.prompt;
  if (
    !PACKET.test(filename) ||
    !PACKET.test(nextFile?.name) ||
    filename.toLowerCase() === nextFile.name.toLowerCase() ||
    !expected ||
    typeof expected !== "string" ||
    used.has(filename)
  )
    refuse();
  const draft = previous;
  const present = editorText(editor);
  const known =
    draft &&
    draft.filename === filename &&
    draft.prompt === expected &&
    draft.editor.deref() === editor &&
    draft.href === location.href;
  if (present.trim() && !(known && draft.ownsText && !draft.edited && present === expected)) {
    throw new OperationError("请保留并处理原会话中的未发送草稿。", "draft_not_empty");
  }
  if (
    !present.trim() &&
    !hasDraftAttachments(editor) &&
    !hasReviewLeftovers(editor) &&
    !(known && draft.picker?.deref()?.files?.length)
  ) {
    // 用户已自行清空输入区，不再对旧控件执行任何操作。
    dispose();
    return false;
  }
  if (!known) {
    refuse();
  }

  const picker = draft.picker?.deref();
  const file = draft.file?.deref();
  const owned = draft.card?.deref();
  const current = reviewCard(editor, filename);
  const check = () => {
    throwIfAborted(signal);
    if (
      !editor.isConnected ||
      location.href !== draft.href ||
      draft.edited ||
      (editorText(editor).trim() && editorText(editor) !== present)
    )
      refuse();
    if (picker?.files?.length && (picker.files.length !== 1 || picker.files[0] !== file)) refuse();
  };
  check();
  if (hasDraftAttachments(editor, current, file)) refuse();
  if (
    current ||
    (owned?.isConnected && !owned.closest("article,[data-message-author-role],[role=log]"))
  ) {
    if (!current || current !== owned || draft.removalAttempted) refuse();
    const remove = removalControl(current, filename);
    if (!remove) refuse();
    // 一个旧任务最多点击一次。撤除失败时不换按钮，不用重试或全局清空控件。
    draft.removalAttempted = true;
    remove.click();
    const gone = await waitFor(() => !current.isConnected && !reviewCard(editor, filename), {
      timeout: 1600,
      signal,
    });
    check();
    if (!gone) refuse();
    await delay(200, signal);
    check();
  }
  if (reviewCard(editor, filename) || hasDraftAttachments(editor, null, file)) refuse();
  if (picker?.isConnected && picker.files.length) {
    // 仅重置扩展上次分配的同一个 File，不触发新一轮 input/change。
    picker.value = "";
    if (picker.files.length) refuse();
  }
  markReviewFiles([{ name: filename }], false);
  if (hasReviewLeftovers(editor) || hasDraftAttachments(editor)) refuse();
  dispose();
  return !!present && editorText(editor) === expected;
}

export function consumeReviewRetry(retryOf) {
  if (retryOf) used.add(retryOf.filename);
}
