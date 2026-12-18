import { useTranslation } from "react-i18next";
export function useCopy() {
  const { i18n } = useTranslation();
  return /^zh/i.test(i18n.language) ? (zh) => zh : (_, en) => en;
}

export function recoveryType(job) {
  if (job.stage !== "failed") return null;
  if (job.errorCode === "closedVote") return "closed";
  if (["notConfirmed", "notSubmitted"].includes(job.errorCode)) return "uncertain";
  if (
    job.failedAt === "waiting" ||
    job.receiveOnly ||
    job.raw ||
    [
      "timeout",
      "token",
      "empty",
      "incomplete",
      "end",
      "format",
      "rank",
      "duplicate",
      "unknown",
      "check",
      "comment",
      "coverage",
      "noFinal",
    ].includes(job.errorCode)
  )
    return "output";
  return "input";
}
export function describeJob(job, tr) {
  const names = {
    queued: ["等待上传", "Queued"],
    opening: ["连接对话", "Connecting"],
    uploading: ["上传附件", "Uploading"],
    confirming: ["确认送达", "Checking delivery"],
    manualSend: ["请在原对话点发送", "Click Send in chat"],
    waiting: ["等待回复", "Reading reply"],
    valid: ["已计票", "Counted"],
    closedVote: ["已提前结束收票", "Voting closed"],
    cancelled: ["已停止", "Stopped"],
    login: ["请登录平台并选择支持文档的模型。", "Sign in and select a model that accepts files."],
    notReady: ["请先登录或刷新平台窗口。", "Sign in or refresh the panel."],
    closedChat: [
      "原对话已关闭，请恢复该平台后重试。",
      "Restore the original chat before retrying.",
    ],
    changedChat: ["请先切回本轮提问所在的对话。", "Return to this round’s chat."],
    generating: ["等上一条回复完成后再发送。", "Wait for the current reply to finish."],
    draft_not_empty: [
      "已保留草稿，请先处理原对话中未发送的文字。",
      "Clear the unsent draft in the original chat.",
    ],
    upload_duplicate: [
      "请先移除原对话里不需要的附件。",
      "Remove other attachments in the original chat.",
    ],
    upload_cleanup_required: [
      "请先移除原对话里残留的互评附件和指令，保留自己的草稿。",
      "Remove the previous review file and prompt. Keep your own draft.",
    ],
    upload_rejected: [
      "平台拒收文件，请检查上传额度与模型支持。",
      "Check file limits and model support.",
    ],
    upload_as_text: [
      "网站将附件转成了正文，请检查附件后重试。",
      "The site pasted text. Attach the file manually.",
    ],
    editor_not_found: [
      "请登录并关闭遮挡输入框的弹窗。",
      "Sign in and dismiss dialogs covering the editor.",
    ],
    button_disabled: ["请等原对话的发送按钮可用。", "Wait for the chat’s Send button."],
    notSubmitted: [
      "指令还在输入框中，请核对附件后在原对话点发送。",
      "Check the attached file and send the pending draft in chat.",
    ],
    notConfirmed: [
      "请先核对原对话。如果已经发出，请复制完整回复并录入。",
      "Check the chat first. If sent, read the reply.",
    ],
    timeout: ["请粘贴完整输出并录入，或重试。", "Paste the complete reply or retry."],
    unexpected: [
      "本轮已中断，请重新提问。",
      "Send the question again.",
    ],
  };
  const text = names[job.errorCode] || names[job.stage];
  if (text) return tr(...text);
  if (recoveryType(job) === "output")
    return (
      job.error ||
      tr("请粘贴完整输出并录入，或重试。", "Paste the complete reply or retry.")
    );
  return tr("请检查原会话后重试。", "Check the conversation and retry.");
}
