// 附件在跨窗口传输时转为 ArrayBuffer，目标页面再还原成文件并触发输入、拖放或粘贴。
export const FILE_TOKEN_ATTRIBUTE = `data-sch-file-token`;
export const APPLY_FILES_EVENT = `sch:applyFiles`;
export const APPLY_FILES_RESULT_EVENT = `sch:applyFilesResult`;

function isArrayBuffer(value) {
  return (
    value instanceof ArrayBuffer || Object.prototype.toString.call(value) === `[object ArrayBuffer]`
  );
}

export function isSerializedFile(file) {
  return (
    !!file && typeof file == `object` && typeof file.name == `string` && isArrayBuffer(file.buffer)
  );
}

// 评审材料必须整批传到目标页面。这里不能像常规附件一样忽略无效项。
export function hasRequiredAttachments(files) {
  if (!Array.isArray(files) || !files.length) return false;
  for (const file of files) {
    if (
      !isSerializedFile(file) ||
      !file.name.trim() ||
      /[\0\r\n/\\]/.test(file.name) ||
      !file.buffer.byteLength ||
      (file.type !== undefined && typeof file.type !== "string") ||
      (file.lastModified !== undefined && !Number.isFinite(file.lastModified))
    )
      return false;
  }
  return true;
}

export async function serializeFiles(files) {
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      type: file.type,
      lastModified: file.lastModified,
      buffer: await file.arrayBuffer(),
    })),
  );
}

export function deserializeFiles(files) {
  return files.map(
    (file) =>
      new File([file.buffer], file.name, {
        type: file.type || `application/octet-stream`,
        lastModified: file.lastModified || Date.now(),
      }),
  );
}

function createFileTransfer(files) {
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  return transfer;
}

function setInputFiles(input, files) {
  const transfer = createFileTransfer(files);
  try {
    input.files = transfer.files;
  } catch {
    return false;
  }
  const assigned = !!input.files && input.files.length > 0;
  if (assigned) {
    input.dispatchEvent(
      new Event(`input`, {
        bubbles: true,
        composed: true,
      }),
    );
    input.dispatchEvent(
      new Event(`change`, {
        bubbles: true,
      }),
    );
  }
  return assigned;
}

function dropFiles(target, files) {
  const transfer = createFileTransfer(files);
  if (transfer.files.length === 0) return false;
  for (let type of [`dragenter`, `dragover`])
    target.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: transfer,
      }),
    );
  const event = new DragEvent(`drop`, {
    bubbles: true,
    cancelable: true,
    dataTransfer: transfer,
  });
  target.dispatchEvent(event);
  return true;
}

function pasteFiles(target, files) {
  const transfer = createFileTransfer(files);
  if (transfer.files.length === 0) return false;
  let event;
  try {
    event = new ClipboardEvent(`paste`, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clipboardData: transfer,
    });
    const data = event.clipboardData;
    if (
      !data ||
      (data.files.length === 0 && files.forEach((file) => data.items.add(file)),
      data.files.length !== files.length)
    )
      return false;
  } catch {
    return false;
  }
  target.focus();
  target.dispatchEvent(event);
  return true;
}

export function applyFiles(method, target, files) {
  if (method === `input`) {
    return target instanceof HTMLInputElement && setInputFiles(target, files);
  }
  return method === `drop` ? dropFiles(target, files) : pasteFiles(target, files);
}

export function findFileTarget(token) {
  const element = document.querySelector(`[${FILE_TOKEN_ATTRIBUTE}="${token}"]`);
  return element instanceof HTMLElement ? element : null;
}
