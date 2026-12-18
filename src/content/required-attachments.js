// 评审模式下，浏览器成功触发 paste、drop、change 还不代表平台已经收到了文件。
// 只有输入区附近新增、名称与本次文件一致的可见卡片才算证据，不采信历史消息和编辑器文字。
import { composerRegion, isDisabled, isVisible, normalizeText } from "./dom.js";
import { hasUnsentFiles } from "./file-input.js";
import { knownDocumentShell } from "./document-sites.js";

// 元宝使用 CSS Modules。匹配稳定的组件名，忽略编译时生成的哈希和轮播布局。
const YB_ITEM = '[class*="FileList_inputFileListItem__"]';
const YB_CARD = [
  YB_ITEM,
  '[class*="FileList_inputFileListItemPdf__"]',
  '[class*="FileList_inputFileListItemLocal__"]',
  '[class*="FileList_inputFileListSwiperItemFile__"]',
].join(",");
const YB_FAILED = [
  '[class*="FileList_uploadFail__"]',
  '[class*="FileList_errorIcon__"]',
  '[class*="ItemPdfInfoWordError__"]',
  '[class*="ItemStatusRetry__"]',
  '[class*="ItemStatusWarning__"]',
  '[class*="ItemPdfRetry__"]',
].join(",");

const EXCLUDED = [
  "textarea,input,[contenteditable]:not([contenteditable=false]),[role=textbox]",
  "nav,aside,output,pre,code,[hidden],[inert],[aria-hidden=true],[role=tooltip]",
  "[data-message-author-role],[data-message-role],[data-role=user],[data-role=assistant]",
  "[data-testid=user-message],[data-testid=assistant-message],model-response,user-query",
  "article,[role=log],[data-virtual-list-item-key],[data-testid=receive_message],[data-testid=send_message]",
  ".ds-message,.ds-assistant-message-main-content,.chat-answers-card-wrap,.chat-response-message",
  ".user-message,.assistant-message,.chat-content-item-assistant,.chat-content-item-user",
  ".agent-chat__list__item,.agent-chat__bubble,.message-toolbar--assistant,.conversation-container user-query",
  '[class*="styles_messageFile__"],.hyc-content-file,[class*="FileList_inputFileListSwiperItemReadonly__"]',
].join(",");
const CARD = [
  YB_CARD,
  ".upload-card,.upload-file-card,.upload-list__item,.attachment-item,.attachment-card",
  "[data-attachment],[data-file-name],[data-filename],[data-file-id]",
  '[data-testid*="attachment" i],[data-testid*="file-card" i]',
  '[class*="file-card" i],[class*="file-item" i],[class*="attachment" i]',
  '[class*="upload-item" i],[class*="file-chip" i],[role="listitem"]',
  '[class*="fileCard" i],[class*="fileItem" i],[class*="file-block" i],[class*="file-preview" i]',
  '[class*="ds-file"],[data-testid*="file_" i],[class*="uploaded-file" i]',
  '[data-testid*="file-pill" i],[data-testid*="file-thumbnail" i],[data-test-id*="file-preview" i]',
  "file-preview,uploader-file-preview,upload-file-preview,.upload-file,.file-preview-container,.file-info,.document-card",
  "[data-upload-status],[data-parse-status],[data-status]",
].join(",");
const STATUS_ATTRS = ["data-upload-status", "data-parse-status", "data-status", "data-state"];
const FAILED =
  /上传失败|解析失败|处理失败|读取失败|重新上传|点击重试|不支持|出错|格式错误|超出限制|(?:^|[^a-z])(failed|failure|error|unsupported|rejected|cancelled|canceled|retry|re-upload)(?:$|[^a-z])/i;
const PENDING =
  /上传中|正在上传|解析中|正在解析|正在读取|读取中|分析中|处理中|排队|等待解析|(?:^|[^a-z])(uploading|processing|parsing|pending|loading|queued|spinner|in-progress|extracting|reading)(?:$|[^a-z])/i;
const READY =
  /^(?:ready|done|uploaded|parsed|complete|completed|success|succeeded|processed|上传成功|上传完成|已上传|已完成|解析完成|已就绪)$/i;

function getRegion(composer) {
  const shell =
    knownDocumentShell(composer) ??
    composer.closest('[data-chat-input-shell],[data-testid="chat_input"]') ??
    composer.closest(".guidance-input-content");
  if (shell) return shell;
  const form = composer.closest("form");
  let root = form ?? composerRegion(composer);
  // 有些富文本输入框的附件行在编辑器工具栏外面。
  for (let depth = 0; depth < 3; depth++) {
    const parent = root.parentElement;
    if (
      !parent ||
      parent === document.body ||
      parent.getBoundingClientRect().height > innerHeight * 0.75 ||
      parent.querySelector(
        "[data-message-author-role],article,[role=log],[data-virtual-list-item-key],[data-testid=receive_message],.ds-message,.chat-answers-card-wrap",
      )
    )
      break;
    root = parent;
  }
  return root;
}

const REMOVE =
  /删除|刪除|移除|取消上传|清除附件|关闭附件|削除|삭제|entfernen|remover|supprimer|eliminar|удалить|\b(?:remove|delete|dismiss|close)\b/i;
const SIZE = /\d+(?:[.,]\d+)?\s*(?:[KMGT]?i?[BO]\b|[KMGT](?=$|\s)|字节|位元組|bytes?\b)/i;
const TYPE =
  /(?:^|[^\w.])(?:TXT|纯文本|文本文档|文本文件|純文字|文字檔案|text document|text file|plain text)(?:$|[^a-z])/i;
const SIGNAL =
  '[role=progressbar],[aria-busy=true],progress,[data-loading=true],[data-uploading=true],[class*="spinner" i],[class*="loading" i]';

function hasRemoval(card) {
  return [
    ...card.querySelectorAll(
      "button,[role=button],[aria-label],[title],[data-testid],[data-test-id],mat-icon,svg use,[class*=remove i],[class*=delete i],[class*=close i]",
    ),
  ].some((node) =>
    REMOVE.test(
      [
        node.getAttribute("aria-label"),
        node.getAttribute("title"),
        node.getAttribute("data-testid"),
        node.getAttribute("data-test-id"),
        node.getAttribute("class"),
        node.getAttribute("href"),
        node.textContent,
      ]
        .filter(Boolean)
        .join(" ")
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .replace(/[-_]/g, " "),
    ),
  );
}

function locateCard(label, root, editor) {
  const yuanbao = label.closest(YB_ITEM) ?? label.closest(YB_CARD);
  if (yuanbao && root.contains(yuanbao) && !yuanbao.contains(editor)) return yuanbao;
  // 智谱的上传卡片位于 picker 内。状态、删除和文件名是平级节点，不能把整个列表当作一张卡。
  const structured = label.closest(
    ".upload-card,.upload-file-card,.attachment-card,.upload-list__item",
  );
  if (structured && root.contains(structured) && !structured.contains(editor)) return structured;
  let card = label;
  for (
    let node = label;
    node && node !== root && !node.contains(editor);
    node = node.parentElement
  ) {
    if (
      node.matches(CARD) ||
      hasRemoval(node) ||
      node.querySelector(SIGNAL) ||
      SIZE.test(node.textContent) ||
      TYPE.test(node.innerText ?? "")
    ) {
      card = node;
      if (
        node.matches(
          "[data-upload-status],[data-parse-status],[data-status],[data-attachment],[data-file-id]",
        ) ||
        hasRemoval(node)
      )
        break;
    }
  }
  return card;
}

// 文件名可能被分成主名和扩展名，或被页面改成带省略号的缩写。缩写必须仍有足够的本轮随机标识。
function matchesName(value, name) {
  if (/^(?:review|final)-[a-f\d]{12}\.txt$/i.test(name)) {
    // 部分预览组件会把文件名转为小写，或者只把不带后缀的名称放入辅助标签。
    name = name.toLowerCase();
    value = value.toLowerCase();
  }
  if (value === name) return true;
  const start = value.indexOf(name);
  if (
    start >= 0 &&
    !/[\w.-]/.test(value[start - 1] ?? "") &&
    !/[\w.-]/.test(value[start + name.length] ?? "")
  )
    return true;
  const compact = value.replace(/\s+/g, "");
  if (compact === name) return true;
  // 部分站点把扩展名单独显示成类型标签。仅当完整随机编号仍精确匹配时允许省去后缀。
  const packet = /^(?:review|final)-[a-f\d]{12}\.txt$/i.test(name);
  if (
    packet &&
    (compact === name.slice(0, -4) ||
      new RegExp("(?:^|[^\\w.-])" + name.slice(0, -4) + "(?:$|[^\\w.-])", "i").test(value))
  )
    return true;
  const parts = compact.split(/…+|\.{3,}/);
  if (
    parts.length !== 2 ||
    !name.startsWith(parts[0]) ||
    !(name.endsWith(parts[1]) || (packet && name.slice(0, -4).endsWith(parts[1])))
  )
    return false;
  const visibleToken = parts
    .join("")
    .replace(/^(review|final)-/i, "")
    .replace(/\.txt$/i, "");
  return /^[a-f\d]{6,}$/i.test(visibleToken);
}

function namedCards(root, composer, files) {
  const names = [...new Set(files.map((file) => normalizeText(file.name)))];
  const cards = new Map();
  const consider = (label, text) => {
    if (!text || text.length > 512) return;
    const value = normalizeText(text.replace(/[\u200b\u200e\u200f\ufeff]/g, ""));
    const matching = names.filter((name) => matchesName(value, name));
    if (
      matching.length !== 1 ||
      label.closest(EXCLUDED) ||
      composer.contains(label) ||
      label.contains(composer) ||
      !isVisible(label)
    )
      return;
    const card = locateCard(label, root, composer);
    if (isVisible(card)) cards.set(card, matching[0]);
  };
  for (const label of root.querySelectorAll(
    "[title],[aria-label],[data-file-name],[data-filename],[mattooltip],[data-tooltip],[aria-description],[data-original-title],[data-name],[data-title]",
  )) {
    for (const attr of [
      "title",
      "aria-label",
      "data-file-name",
      "data-filename",
      "mattooltip",
      "data-tooltip",
      "aria-description",
      "data-original-title",
      "data-name",
      "data-title",
    ])
      consider(label, label.getAttribute(attr));
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.length > 512 || !node.parentElement || node.parentElement.closest(EXCLUDED)) continue;
    consider(node.parentElement, node.textContent);
    // 文件名已经直接落在卡片上时，不再把外层预览区的聚合文本二次当作附件。
    // 否则添加移除按钮后，外层会吞掉原卡片，导致重传无法验证同一个 DOM 节点。
    if (cards.has(node.parentElement)) continue;
    // 文件基名与后缀常在相邻的 span 中，后面还紧跟格式、大小及隐藏图标。
    const next = node.parentElement.nextElementSibling;
    if (
      next &&
      node.parentElement.childNodes.length === 1 &&
      isVisible(next) &&
      !next.closest(EXCLUDED) &&
      /^\s*\.txt\s*$/i.test(next.textContent)
    ) {
      consider(node.parentElement, node.textContent.trim() + next.textContent.trim());
    }
    const parent = node.parentElement.parentElement;
    if (
      parent &&
      parent !== root &&
      !parent.contains(composer) &&
      !parent.querySelector(EXCLUDED)
    ) {
      consider(parent, parent.innerText);
      if (parent.childElementCount > 1) consider(parent, parent.textContent);
    }
  }
  return [...cards].filter(
    ([card]) => ![...cards.keys()].some((other) => other !== card && other.contains(card)),
  );
}

export function attachmentActivity(composer) {
  const root = getRegion(composer);
  return [...root.querySelectorAll(CARD + "," + SIGNAL)].filter(
    (node) =>
      !node.closest(EXCLUDED) &&
      !node.contains(composer) &&
      !composer.contains(node) &&
      isVisible(node),
  );
}

function inspectCard(element, name) {
  let pending = false;
  let failed = false;
  let explicitReady = false;
  let unknown = false;
  const elements = [element, ...element.querySelectorAll("*")];
  const yuanbao = element.matches(YB_CARD);
  for (const node of elements) {
    if (yuanbao && node instanceof HTMLElement && isVisible(node)) {
      if (node.matches(YB_FAILED)) failed = true;
      if (node.matches('[class*="FileList_finishShowCount__"]') && node.textContent.trim())
        explicitReady = true;
      if (
        node.matches('[class*="FileList_inputFileListItemStatus__"]') &&
        /(?:\d+(?:\.\d+)?\s*%|上传|等待|处理中|解析中|uploading|waiting|processing)/i.test(
          node.innerText,
        ) &&
        !/成功|完成|已上传|uploaded|complete/i.test(node.innerText)
      )
        pending = true;
    }
    if (node.closest(EXCLUDED)) continue;
    // 进度图标常是 SVG，不能用只接受 HTMLElement 的通用可见性判断。
    if (node instanceof SVGElement) {
      const style = getComputedStyle(node);
      if (
        !node.getClientRects().length ||
        style.visibility === "hidden" ||
        Number(style.opacity) === 0
      )
        continue;
    } else if (!isVisible(node)) continue;
    for (const attr of STATUS_ATTRS) {
      const state = node.getAttribute(attr)?.trim();
      if (!state || /^(open|closed)$/i.test(state)) continue;
      if (FAILED.test(state)) failed = true;
      else if (PENDING.test(state)) pending = true;
      else if (READY.test(state)) explicitReady = true;
      else unknown = true;
    }
    const classes = [...node.classList]
      .filter((value) => !value.includes(":"))
      .map((value) => value.replace(/([a-z\d])([A-Z])/g, "$1-$2"))
      .join(" ");
    const text = [...node.childNodes]
      .filter((child) => child.nodeType === Node.TEXT_NODE)
      .map((child) => normalizeText(child.textContent))
      .filter((value) => value !== name);
    for (const attr of ["aria-label", "title", "aria-description"]) {
      const label = node.getAttribute(attr)?.trim();
      if (label && label !== name) text.push(label);
    }
    if (node.matches(".upload-card__status.is-error,.upload-card__error-mark,.upload-card--paste"))
      failed = true;
    if (
      node.matches(".upload-card__status") &&
      text.some(
        (value) =>
          /上传|解析|处理|等待|排队|upload|process|pars|wait/i.test(value) &&
          !READY.test(value) &&
          !/(?:成功|完成|已上传|uploaded|processed|parsed|complete)/i.test(value),
      )
    )
      pending = true;
    if (FAILED.test(classes) || text.some((value) => FAILED.test(value))) failed = true;
    if (
      PENDING.test(classes) ||
      text.some((value) => PENDING.test(value)) ||
      node.matches(
        "[aria-busy=true],[role=progressbar],[data-uploading=true],[data-loading=true],mat-spinner,mat-progress-spinner",
      ) ||
      (node instanceof HTMLProgressElement && node.position < 1)
    )
      pending = true;
    if (
      text.some(
        (value) =>
          READY.test(value) ||
          /^(?:解析成功|已就绪|已解析|文件已上传|已上傳|上傳成功|已完成|処理完了|업로드 완료|upload complete|upload successful)$/i.test(
            value,
          ),
      ) ||
      node.matches("[data-uploaded=true],[data-ready=true]")
    ) {
      explicitReady = true;
    }
  }
  const status = failed ? "failed" : pending ? "pending" : unknown ? "unknown" : "ready";
  // 无明确完成标记时，由 attachment-monitor 额外要求同一张卡片经历过上传中状态。
  return { element, name, status, explicitReady, fingerprint: name };
}

export function createRequiredAttachmentReader(getSendButton) {
  const disabledButtons = new WeakMap();
  return (composer, files) => {
    const cards = namedCards(getRegion(composer), composer, files);
    const button = cards.length ? getSendButton?.() : null;
    return cards.map(([element, name]) => {
      const card = inspectCard(element, name);
      // 部分站点无成功标记。仅在同一文件卡片存续期间，记录同一发送按钮由禁用到可用的变化。
      if (button && isVisible(button)) {
        if (isDisabled(button)) {
          disabledButtons.set(element, button);
        } else if (disabledButtons.get(element) === button && card.status === "ready") {
          card.explicitReady = true;
        } else if (card.status === "ready" && !card.explicitReady) {
          // 有些小文件瞬间上传完成，无进度事件。要求可见卡片、同名文件、可用发送按钮及独立的附件证据。
          const metadata = (element.innerText || "").replace(name, "");
          const fileType = element.querySelector(
            '.upload-card__meta,.file-type,.file-preview-type,[data-file-type],[class*="FileList_fileType__"]',
          );
          const structured =
            fileType &&
            isVisible(fileType) &&
            TYPE.test(fileType.innerText) &&
            (element.matches(YB_CARD) ||
              element.matches(
                ".upload-card,.attachment-card,.file-preview-container,file-preview",
              )) &&
            element.querySelector(
              '.upload-card__name,.file-name,[data-file-name],.file-preview-name,[class*="FileList_inputFileListItemPdfInfoName__"]',
            );
          if (
            structured ||
            hasRemoval(element) ||
            (SIZE.test(metadata) && (TYPE.test(metadata) || element.matches(CARD)))
          ) {
            card.explicitReady = true;
            card.inferred = true;
          }
        }
      }
      return card;
    });
  };
}

// 复用对话时，历史消息里的附件不应被误判为编辑器中的待发送材料。
export function hasDraftAttachments(composer, ownedCard = null, ownedFile = null) {
  const root = getRegion(composer);
  const owned = (node) => ownedCard && (node.contains(ownedCard) || ownedCard.contains(node));
  if (
    [...root.querySelectorAll(YB_CARD)].some(
      (card) => !owned(card) && !card.closest(EXCLUDED) && isVisible(card),
    )
  )
    return true;
  return [
    ...root.querySelectorAll(
      '.upload-card,.upload-file-card,.upload-list__item,[data-attachment],[data-file-name],[data-filename],[data-file-id],[class*="file-card" i],[class*="file-item" i],[class*="fileCard" i],[class*="fileItem" i],[class*="attachment" i],[class*="ds-file"],[data-testid*="attachment" i],input[type=file],[data-testid*="file-pill" i],[data-testid*="file-thumbnail" i],file-preview,uploader-file-preview,.file-preview-container,.upload-file-item,.document-card',
    ),
  ].some((node) => {
    if (owned(node)) return false;
    if (node.matches("input[type=file]"))
      return (
        hasUnsentFiles(node) &&
        !(ownedFile && node.files.length === 1 && node.files[0] === ownedFile) &&
        !node.parentElement.closest(EXCLUDED)
      );
    if (node.closest(EXCLUDED) || !isVisible(node) || node.contains(composer)) return false;
    if (node.matches(".upload-card,.upload-file-card,.upload-list__item")) return true;
    if (
      node.closest(
        'button[data-testid="upload_file_button"],.upload-attachment-picker,button[data-new-input-control="add-tools-trigger"]',
      )
    )
      return false;
    return (
      node.matches("[data-attachment],[data-file-name],[data-filename],[data-file-id]") ||
      hasRemoval(node) ||
      SIZE.test(node.innerText) ||
      /\.\w{1,10}\b/.test(node.innerText) ||
      !!node.querySelector("img")
    );
  });
}

// 清理比识别上传更严格。卡片必须独一、文件名称必须保留完整任务标识，省略号不足以授权删除。
export function reviewCard(composer, filename) {
  const [first, second] = namedCards(getRegion(composer), composer, [{ name: filename }]);
  if (!first || second) return null;
  const card = first[0];
  if (
    !card.matches(YB_CARD) &&
    !card.matches(
      '.upload-card,.upload-file-card,.upload-list__item,.attachment-item,.attachment-card,[data-attachment],[data-file-name],[data-filename],[data-file-id],[data-testid*="file-pill" i],[data-testid*="file-thumbnail" i],[data-testid*="attachment" i],file-preview,uploader-file-preview,.file-preview-container,.file-card,.file-item,.ds-file,.ds-file-card,.upload-file-item,.document-card',
    )
  )
    return null;
  if (
    card.querySelectorAll(
      "[data-attachment],.upload-card,.attachment-card,.file-card,.upload-list__item",
    ).length > 1
  )
    return null;
  const labels = [card.innerText, card.textContent];
  for (const node of [
    card,
    ...card.querySelectorAll("[title],[data-file-name],[data-filename],[aria-label]"),
  ]) {
    for (const attr of ["title", "data-file-name", "data-filename", "aria-label"])
      labels.push(node.getAttribute(attr));
  }
  const stem = filename.slice(0, -4).toLowerCase();
  return labels.some((label) => label?.toLowerCase().includes(stem)) ? card : null;
}

// 绝不点击未知删除按钮。记住未能确认已发送的评审文件名，用户移除卡片后即可继续发送。
const outstanding = new Set();
export function markReviewFiles(files, attached) {
  for (const { name } of files) {
    if (attached) outstanding.add(name);
    else outstanding.delete(name);
  }
}
export function hasReviewLeftovers(composer) {
  if (!outstanding.size) return false;
  const root = getRegion(composer);
  if (
    namedCards(
      root,
      composer,
      [...outstanding].map((name) => ({ name })),
    ).length
  )
    return true;
  return [...root.querySelectorAll("input[type=file]")].some(
    (input) =>
      hasUnsentFiles(input) &&
      Array.from(input.files ?? []).some((file) => outstanding.has(file.name)),
  );
}
