// 评审与总结会重复查询当前轮次，只读取可见的对话 DOM，不触发复制或其他页面操作。
import { isReplyExtractionConfig, MAX_REPLY_LENGTH } from "../shared/reply-validation.js";
import {
  extractDomReply,
  isRendered,
  resolveAnswer,
  serializeAnswer,
  YUANBAO_USER,
} from "./reply.js";

const USER = [
  '[data-message-author-role="user"]',
  '[data-message-role="user"]',
  '[data-msg-role="user"]',
  '[data-sender-type="user"]',
  '[data-message-type="user"]',
  '[data-role="user"]',
  '[data-role="human"]',
  '[data-turn-role="User" i]',
  '[data-testid="user-message"]',
  '[data-testid="send_message"]',
  '[data-testid="user_message"]',
  '[data-testid="chat_message_user"]',
  '[data-testid="send_message"] [data-testid="message_text_content"]',
  '[data-content-search-unit-key$=":user"]',
  "user-query",
  "user-message",
  ".user-message",
  ".chat-user-message",
  ".chat-content-item-user",
  ".ds-user-message",
  ".ds-user-message-main-content",
  ".ds-message--user",
  YUANBAO_USER,
  ".message--user",
  ".message-item--user",
  ".chat-message--user",
  ".message-row--user",
  ".chat-question",
  ".chat-question-card-wrap",
  ".chat-questions-card-wrap",
  ".chat-question-content",
  ".chat-question-text",
  ".question-container",
].join(",");
const ASSISTANT = [
  '[data-message-author-role="assistant"]',
  '[data-message-role="assistant"]',
  '[data-msg-role="assistant"]',
  '[data-sender-type="assistant"]',
  '[data-message-type="assistant"]',
  '[data-role="assistant"]',
  '[data-role="model"]',
  '[data-turn-role="Model" i]',
  '[data-testid="assistant-message"]',
  '[data-testid="receive_message"]',
  '[data-testid="assistant_message"]',
  '[data-testid="chat_message_assistant"]',
  '[data-content-search-unit-key$=":assistant"]',
  ".agent-chat__bubble--ai",
  ".message--assistant",
  ".message-item--assistant",
  ".message-row--assistant",
  ".chat-message--assistant",
  ".assistant-message-content",
  "assistant-message",
  "model-response",
  ".assistant-message",
  ".font-claude-response",
  ".ds-assistant-message-main-content",
  ".ds-message--assistant",
  ".chat-content-item-assistant",
  ".chat-response-message",
  ".chat-answers-card-wrap",
  ".chat-answer-card-wrap",
  ".chat-assistant",
].join(",");
const EDITOR = [
  'textarea,input,[contenteditable]:not([contenteditable="false"]),[role="textbox"]',
  '[data-chat-input-shell],[data-slate-editor="true"],[data-slate-placeholder]',
  '.guidance-input-content,[data-testid="chat_input_input"]',
  ".chat-sender,.text-input-field,#composer-background,#searchbar-editor",
].join(",");
const OUTSIDE_CHAT = [
  EDITOR,
  "nav,aside,header,footer,button",
  "pre *,code *",
  '[role="dialog"]',
  '[role="navigation"]',
  '[role="menu"]',
  "[hidden]",
  "[inert]",
  '[aria-hidden="true"]',
].join(",");
const OMIT_FILES = [
  "[data-attachment],[data-file-name],[data-filename],[data-file-id]",
  '[data-testid*="attachment" i],[data-testid*="file-card" i],[data-testid*="file_card" i]',
  ".ds-file,.ds-file-card,.chat-question-file,.file-card,.attachment-list",
  '[class*="file-card-"],[class*="fileCard-"],[class*="attachment-item"]',
  "file-preview, .file-preview-container, .attachment-container",
].join(",");
const OMIT_TOOLBARS = [
  '[role="toolbar"],[data-answer-feedback-toolbar],[data-testid="code-block-copy"]',
  ".code-block-header,.code-header,.copy-button,.copy-code,.ds-code-block-header",
  ".ds-code-block-toolbar,.code-block-toolbar,.code-toolbar > .toolbar,.code-language",
  ".react-syntax-highlighter-line-number,.hljs-ln-numbers,.line-numbers-rows",
  '[data-testid="code_block_header"],[data-testid="message_action_bar"]',
  ".message-toolbar--assistant,.message-toolbar--user,.agent-chat__conv--ai__toolbar",
  ".ds-assistant-message-thinking,model-thoughts,.thinking-content,.reasoning-content",
  ".cdk-visually-hidden,.screen-reader-user-query-label,.screen-reader-model-response-label",
  "prompt-copy-button,prompt-edit-button,thinking-overlay,.thoughts-content,.code-block-decoration",
].join(",");
const USER_EXCLUSIONS = [EDITOR, OMIT_FILES, OMIT_TOOLBARS].join(",");
const YUANBAO_EXCLUSIONS = [
  USER_EXCLUSIONS,
  ".hyc-content-file,.hyc-content-file__info,.hyc-content-card,.hyc-content-img",
  '[class*="styles_messageFile__"],[class*="styles_hyc-content-file__"],[class*="FileList_inputFileList"]',
  ".agent-chat__bubble__prefix,.agent-chat__bubble__suffix,.agent-chat__bubble__avatar",
  ".agent-chat__conv--human__toolbar,.hyc-content-md__expand,.hyc-content-text__expand",
  ".hyc-content-text__deep-search-prefix,.copy-btn,.expand-btn,[data-action=copy],[data-action=expand]",
  '[class*="ToolbarCopy_"],[class*="ExpandButton_"],[class*="CollapseButton_"]',
].join(",");

function readQuestion(user) {
  const bubble = user.closest(YUANBAO_USER);
  if (!bubble) return serializeAnswer(user, USER_EXCLUSIONS, false, true)?.trim();

  // 元宝把文件预览、大小和工具按钮放在同一个用户气泡里，优先读取独立的提问正文。
  const root = bubble.querySelector(".agent-chat__bubble__content") ?? bubble;
  const parts = [...root.querySelectorAll(".hyc-content-text")].filter(
    (node) =>
      !node.closest(YUANBAO_EXCLUSIONS) &&
      !node.parentElement.closest(".hyc-content-text") &&
      (isRendered(node) || getComputedStyle(node).display === "contents"),
  );
  return (parts.length ? parts : [root])
    .map((node) => {
      const text = serializeAnswer(node, YUANBAO_EXCLUSIONS, false, true)?.trim();
      if (!text) return "";
      // CSS 截行时 DOM 已含完整原文。真正截断的预览只用同一正文节点上匹配的全文，
      // 不点击展开控件，不从别的轮次借文字，也不将任意前缀当成完整提问。
      if (/(?:…|\.{3})$/.test(text)) {
        const prefix = text.replace(/(?:…+|\.{3})$/, "").trim();
        const full = (node.getAttribute("data-full-text") || node.title || "").trim();
        if (prefix && full.startsWith(prefix) && full.length > prefix.length) return full;
      }
      return text;
    })
    .filter(Boolean)
    .join("\n");
}

const STREAMING = [
  '[data-is-streaming="true"]',
  '[data-streaming="true"]',
  '[data-generating="true"]',
  '[data-state="streaming"]',
  '[data-status="generating"]',
  '[data-talvt-turn-state="streaming"]',
  '[data-message-status="streaming"]',
  '[data-state="generating"]',
  ".result-streaming",
  ".response-streaming",
  ".is-generating",
  'model-response[aria-busy="true"]',
  'model-response message-content[aria-busy="true"]',
  "model-response .response-loading, model-response .loading-indicator",
].join(",");
const STOP_CONTROL = [
  '[data-testid="stop-button"]',
  '[data-test-id="stop-button"]',
  '[data-test-id="stop-response-button"]',
  '[data-test-id="stop-generating-button"]',
  '[data-testid="stop-generating-button"]',
  '[data-testid="stop_response"]',
  '[data-testid="stop_message"]',
  '[data-testid="stopButton"]',
  ".stop-generating",
  ".stop-response",
  "#yuanbao-stop-btn",
  ".send-button.stop",
  ".send-button--stop",
  ".chat-sender .stop-button",
  '[data-action="stop-generation"]',
].join(",");
const STOP_LABEL =
  /^(?:stop(?: generating(?: response)?| generation| response| responding| answering| streaming| output| thinking)?|cancel generation|停止(?:生成(?:回答|回复)?|输出|回答|回复|响应|思考|作答|回覆|輸出|產生|回應)?|中止生成)\s*(?:[(（].*?[)）])?$/i;

// 只看当前消息附近的生成态。历史轮次的加载节点、朗读和录音按钮不代表正在写答案。
function generating(answer, user) {
  function isHistorical(node) {
    return [answer, user].some(
      (current) =>
        current &&
        !current.contains(node) &&
        !node.contains(current) &&
        node.compareDocumentPosition(current) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }
  for (const indicator of document.querySelectorAll(STREAMING)) {
    if (!indicator.closest(OUTSIDE_CHAT) && !isHistorical(indicator) && isRendered(indicator))
      return true;
  }
  for (const control of document.querySelectorAll(`${STOP_CONTROL},button,[role="button"]`)) {
    if (
      control.closest(
        'nav,aside,pre,code,[hidden],[inert],[aria-hidden="true"],[role=dialog],[role=menu],audio,video',
      ) ||
      control.matches(':disabled,[aria-disabled="true"]') ||
      (isHistorical(control) && control.closest(ASSISTANT + "," + USER))
    )
      continue;
    const labels = [control.getAttribute("aria-label"), control.title, control.textContent];
    if (
      labels.some((text) =>
        /朗读|播放|录音|语音|录屏|音频|屏幕共享|audio|playback|recording|reading aloud|speaking/i.test(
          text ?? "",
        ),
      )
    )
      continue;
    const isStop =
      control.matches(STOP_CONTROL) || labels.some((text) => text && STOP_LABEL.test(text.trim()));
    if (isStop && isRendered(control)) return true;
  }
  return false;
}

// 智谱的部分版本只在完成后给回答挂载工具栏。只接受同一局部容器下唯一的正文，
// 不使用页面中任意一个 markdown 区块，避免把文件预览、示例或历史回复当作最新答案。
function glmAnswer(profile) {
  if (
    location.hostname !== "chatglm.cn" &&
    !profile?.copyButtonSelector?.includes("message-toolbar--assistant")
  )
    return;
  const toolbar = lastMessage(".message-toolbar--assistant", USER);
  let scope = toolbar?.parentElement;
  for (let level = 0; level < 3 && scope && !scope.matches("main,body,[role=log]"); level++) {
    if (scope.querySelectorAll(".message-toolbar--assistant").length !== 1) break;
    const bodies = [...scope.querySelectorAll(".markdown-body")].filter(
      (node) =>
        isRendered(node) &&
        !node.closest(
          USER + "," + OUTSIDE_CHAT + ",.code-preview,.thinking-content,.reasoning-content",
        ),
    );
    if (bodies.length === 1) return bodies[0];
    if (bodies.length > 1) {
      // 清言可能把同一条输出拆为多个 Markdown 块。只合并同一回复中的正文。
      if (scope.querySelector(USER) || scope.querySelectorAll(ASSISTANT).length > 1) break;
      return scope;
    }
    scope = scope.parentElement;
  }
}

function lastMessage(selector, excluded, before) {
  const messages = document.querySelectorAll(selector);
  for (let i = messages.length - 1; i >= 0; i--) {
    const node = messages[i];
    if (
      before &&
      (node.contains(before) ||
        before.contains(node) ||
        !(node.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING))
    )
      continue;
    if (node.closest(OUTSIDE_CHAT) || node.closest(excluded) || !isRendered(node)) continue;
    return node;
  }
}

// 有些代码高亮器用每行一个 span / div 表示换行，textContent 会把排名和点评粘在一起。
// 只还原最新回答内的行边界。若重排前后除空白外的字符有变化，则保留原文交给验证器拒绝。
function restoreReceiptLines(answer, text, excluded) {
  if (!/(?:REVIEW|FINAL|INCOMPLETE)\s+[A-F0-9]{12}/i.test(text)) return text;
  const blocks = answer.querySelectorAll("pre,.cm-content,.hljs-ln");
  const block = Array.from(blocks).findLast((el) => isRendered(el) && !el.closest(excluded));
  if (!block) return text;
  const source = block.querySelector("code") ?? block;
  const rows = source.querySelectorAll(
    ":scope > .line,:scope > .code-line,:scope > .hljs-line,:scope > .cm-line,:scope > [data-line],:scope > div,.hljs-ln-code",
  );
  const formatted =
    rows.length < 2
      ? source.innerText
      : Array.from(rows)
          .filter((row) => (isRendered(row) || !row.textContent) && !row.closest(excluded))
          .map((row) => serializeAnswer(row, excluded, false, true) ?? "")
          .join("\n");
  // innerText 在行内高亮节点中可能丢失换行，不能把已经还原的多行回执压成一行。
  if (!formatted || formatted.trim().split("\n").length < text.trim().split("\n").length)
    return text;
  return formatted.replace(/\s/g, "") === text.replace(/\s/g, "") ? formatted : text;
}

export function readReviewStatus(profile) {
  const status = { busy: false };
  if (profile === false || (profile !== undefined && !isReplyExtractionConfig(profile))) {
    return { ...status, error: "unavailable" };
  }
  try {
    const current = resolveAnswer(profile);
    const glm = glmAnswer(profile);
    if (current.error === "ambiguous" && !glm) return { ...status, error: current.error };
    let roleAnswer = current.gemini ? current.answer : lastMessage(ASSISTANT, USER);
    if (
      glm &&
      (!roleAnswer || roleAnswer.compareDocumentPosition(glm) & Node.DOCUMENT_POSITION_FOLLOWING)
    ) {
      roleAnswer = glm;
    }
    let answer = current.answer?.closest(OUTSIDE_CHAT) ? undefined : current.answer;
    // 部分站点只在回答完成后挂载工具栏，基于工具栏的选择器会短暂指向上一轮。
    if (
      roleAnswer &&
      (!answer ||
        (!answer.contains(roleAnswer) &&
          answer.compareDocumentPosition(roleAnswer) & Node.DOCUMENT_POSITION_FOLLOWING))
    ) {
      answer = roleAnswer;
    }
    let user = current.gemini ? current.user : lastMessage(USER, ASSISTANT);
    // 虚拟列表可能只保留上一个可识别的用户气泡，不要将它配到下一条回答上。
    if (!current.gemini && user && answer && !answer.contains(user)) {
      const previous = lastMessage(ASSISTANT, USER, answer);
      if (
        previous &&
        !previous.contains(user) &&
        user.compareDocumentPosition(previous) & Node.DOCUMENT_POSITION_FOLLOWING
      ) {
        user = undefined;
      }
    }
    status.busy = generating(answer, user);
    if (user) {
      const text = readQuestion(user);
      if (text?.length > MAX_REPLY_LENGTH) status.error = "tooLarge";
      else if (text) status.userText = text;
    }
    if (!answer || answer.closest(USER) || answer.closest(OUTSIDE_CHAT)) return status;
    if (
      answer.matches('[aria-busy="true"]') ||
      answer.closest(".message--assistant[aria-busy=true],model-response[aria-busy=true]")
    )
      status.busy = true;
    // 同一个问答容器可以包含提问和回答。若提问在容器之后，则新一轮还没有回答。
    if (
      user &&
      !answer.contains(user) &&
      answer.compareDocumentPosition(user) & Node.DOCUMENT_POSITION_FOLLOWING
    )
      return status;

    const isGlm = location.hostname === "chatglm.cn" ||
      profile?.copyButtonSelector?.includes("message-toolbar--assistant");
    const excludeSelector = [USER, EDITOR, OMIT_TOOLBARS, profile?.excludeSelector,
      isGlm && OMIT_FILES, isGlm && ".code-preview,.reasoning,.think-content"]
      .filter(Boolean)
      .join(",");
    let result = extractDomReply(answer, { ...profile, excludeSelector }, true);
    if (
      !current.gemini &&
      !result.ok &&
      result.error === "notFound" &&
      roleAnswer &&
      answer.contains(roleAnswer)
    ) {
      result = extractDomReply(roleAnswer, { excludeSelector }, true);
    }
    if (result.ok) {
      const text = restoreReceiptLines(answer, result.text, excludeSelector);
      if (
        /^(?:(?:正在)?(?:思考|生成|加载|搜索|推理)中?|thinking|generating|loading)[.。…\s]*$/i.test(
          text.trim(),
        )
      ) {
        status.busy = true;
      }
      if (text.length > MAX_REPLY_LENGTH) status.error = "tooLarge";
      else status.reply = text;
    } else if (result.error === "notFound" && current.gemini) {
      // 已显示最终正文时，折叠或展开“思考过程”都不应让轮询误判为仍在生成。
      status.busy ||= Array.from(
        answer.querySelectorAll("model-thoughts,thinking-overlay,.thoughts-content"),
      ).some((element) => isRendered(element));
    } else if (result.error !== "notFound") {
      status.error = result.error;
    }
    return status;
  } catch {
    return { ...status, error: "unavailable" };
  }
}
