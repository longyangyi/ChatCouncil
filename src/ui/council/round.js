import { MAX_REPLY_LENGTH } from "../../shared/reply-validation.js";

// 只保留当前页面每个空间最后一次统一提问。按标签实例而非平台名区分重复打开的网站。
const rounds = new Map();
// 按空间、提问轮次、标签实例绑定，仅内存保存。避免重试或切换模式时把评审票当成初答。
const originals = new Map();
export function rememberAnswers(spaceId, round, question, candidates) {
  if (getRound(spaceId)?.id !== round?.id) return;
  const previous = originals.get(spaceId);
  const answers = new Map(previous?.answers);
  for (const entry of candidates) answers.set(entry.id, { ...entry });
  originals.set(spaceId, {
    roundId: round?.id,
    question,
    answers,
    selected: candidates.map((entry) => entry.id),
  });
}
export function getOriginals(spaceId) {
  const snapshot = originals.get(spaceId);
  return snapshot?.roundId === getRound(spaceId)?.id ? snapshot : undefined;
}
export function isCouncilReceipt(raw) {
  // 这里只用于从原答候选中排除协议，投票仍须用本次任务的标识和校验码单独验证。
  return /^[\t `~#*>_]*(?:(?:text|plain[ \t]*text|纯文本)[ \t]+)?(?:REVIEW|FINAL|INCOMPLETE)[*_\x60]*[\s:：]+[*_\x60]*[a-f0-9]{12}\b/im.test(
    (raw ?? "").replace(/[\u200b\u2060\ufeff]/g, ""),
  );
}

const listeners = new Set();
let nextId = 0;

export const getRound = (spaceId) => rounds.get(spaceId);

export function subscribeRounds(listener) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function notify() {
  // 评审面板只旁听普通发送，面板自身的异常不能中断消息或附件发送。
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      console.warn("[Council] Could not refresh the round preview.");
    }
  }
}

function publish(round) {
  rounds.set(round.spaceId, round);
  notify();
}

export function clearRound(spaceId) {
  originals.delete(spaceId);
  if (rounds.delete(spaceId)) notify();
}

export function retainRounds(spaceIds) {
  const active = new Set(spaceIds);
  for (const id of new Set([...rounds.keys(), ...originals.keys()]))
    if (!active.has(id)) clearRound(id);
}

// 富文本编辑器和消息卡片会把同一段问题拆成多行，或插入不换行空格、零宽占位符。
// 仅在比对时归一化，实际分发的原题和回答不做改写。
const normalize = (text) => text.trim().replace(/\r\n?/g, "\n");
const displayText = (text) =>
  text
    .replace(/[\u200b\u2060\ufeff]/gu, "")
    .trim()
    .replace(/\s+/gu, " ");

// 指纹仅用于提示正文是否重复。旧回复、不相关的单独提问和附件都不写入轮次记录。
function fingerprint(text) {
  const value = displayText(text);
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return value.length + ":" + hash;
}

export function startRound(
  spaceId,
  text,
  platforms,
  { hasAttachments = false, registry, status } = {},
) {
  originals.delete(spaceId);
  const id = ++nextId;
  const truncated = text.length > MAX_REPLY_LENGTH;
  const targets = new Map(platforms.map(({ instanceId, appId }) => [instanceId, { appId, state: "pending" }]));
  publish({ id, spaceId, question: truncated ? "" : text, truncated, hasAttachments, targets });

  // 快速连续提问时，上一轮的发送回执或页面查询可能更迟返回。
  function update(instanceId, patch) {
    const round = getRound(spaceId);
    if (round?.id !== id || !round.targets.has(instanceId)) return;
    const next = new Map(round.targets);
    next.set(instanceId, { ...next.get(instanceId), ...patch });
    publish({ ...round, targets: next });
  }

  // 只发起异步读取，不等待结果，不触碰剪贴板，不阻塞普通提问。
  async function snapshot(page) {
    try {
      const before = await page.getReviewStatus?.();
      if (before?.busy !== false || before.error || before.reply?.length > MAX_REPLY_LENGTH) return;
      update(page.instanceId, {
        previous: before.reply ? fingerprint(before.reply) : null,
        previousConversation: before.conversation,
        unanswered: !before.reply && !!before.userText?.trim(),
      });
    } catch {
      // 页面可能正在加载或已关闭，评审前会提示无法验证。
    }
  }

  // 外部链接自动发送时，页面可能还未挂载。等各个实例就绪后分别取样。
  const waiting = new Set(targets.keys());
  function probe() {
    for (const instanceId of waiting) {
      const page = registry.get(instanceId);
      if (!page || !status.get(instanceId).ready) continue;
      waiting.delete(instanceId);
      void snapshot(page);
    }
  }
  if (registry) {
    probe();
  } else {
    for (const page of platforms) void snapshot(page);
  }
  const stopRegistry = registry?.subscribe(probe);
  const stopStatus = status?.subscribe(probe);

  let finished = false;
  return {
    onResult({ instanceId, result, removed }) {
      if (finished) return;
      waiting.delete(instanceId);
      update(instanceId, { state: result?.ok === true && !removed ? "sent" : "failed" });
    },
    finish() {
      if (finished) return;
      finished = true;
      stopRegistry?.();
      stopStatus?.();
      const round = getRound(spaceId);
      if (round?.id !== id) return;
      // 附件准备失败或任务被取消时，未收到发送回执的目标不能视为已回答。
      for (const [instanceId, target] of round.targets) {
        if (target.state === "pending") update(instanceId, { state: "failed" });
      }
    },
  };
}

// 元宝少数版本将纯文本文件摘要放在正文的前后。只有出现完整的“文件名 + 大小”
// 组合，且剥离后与整道原题一致时才接受，不能把包含原题的追问当作同一轮。
function matchesAttachmentQuestion(text, question) {
  const start = text.indexOf(question);
  if (start < 0 || !question) return false;
  const end = start + question.length;
  // 要求正文边界完整，以免短问题恰好只是文件名的一部分。
  if ((start && text[start - 1] !== " ") || (end < text.length && text[end] !== " ")) return false;
  const before = text.slice(0, start).trim();
  const after = text.slice(end).trim();
  const file = /^[^\s/\\<>]{1,250}\.(?:pdf|txt|docx?|xlsx?|pptx?|md|csv|png|jpe?g|webp)\s*(?:[·|,，]\s*)?(?:[a-z]{2,5}\s*)?\d+(?:[.,]\d+)?\s*(?:[KMGT]?i?B|字节|bytes?)$/i;
  const control = /^(?:展开(?:全文)?|收起|复制(?:内容)?|编辑|Show more|Collapse|Copy|Edit)$/i;
  return (file.test(before) && (!after || file.test(after) || control.test(after))) ||
    (!before && file.test(after));
}

// 手动与自动使用同一套轮次核对规则。附件不随 TXT 再次分发。
export function answerIssue(round, instanceId, text, status) {
  if (!round) return "missingRound";
  const latest = getRound(round.spaceId);
  if (latest?.id !== round.id) return "changedRound";
  const target = latest.targets.get(instanceId);
  if (!target) return "notTarget";
  if (target.state === "pending") return "pending";
  if (target.state !== "sent") return "sendFailed";
  if (round.truncated) return "longQuestion";
  if (!round.question.trim()) return "unknownQuestion";
  if (status?.busy) return "busy";
  if (
    status?.error === "tooLarge" ||
    [text, status?.reply, status?.userText].some((value) => value?.length > MAX_REPLY_LENGTH)
  )
    return "tooLarge";
  if (status?.busy !== false || status.error) return "unavailable";
  const userText = displayText(status.userText ?? "");
  const question = displayText(round.question);
  if (userText && userText !== question &&
      !(round.hasAttachments && target.appId === "HunYuan" && matchesAttachmentQuestion(userText, question))) {
    return "differentQuestion";
  }
  if (!text?.trim() || !status.reply?.trim()) return "empty";
  if (target.previous && target.previous === fingerprint(status.reply)) return "stale";
  if (normalize(text) !== normalize(status.reply)) return "changed";
  // null 代表发送前页面确实没有回答，undefined 才表示未能确认旧内容。
  // 若发送前已有未完成的提问，且本次没有读到题目，不能把迟到的上一答误认成本轮回答。
  if (target.previous === undefined || (!userText && target.unanswered)) return "missingBaseline";
  if (isCouncilReceipt(text)) return "receipt";
  // 首问常使首页切到新会话地址。已有旧答时，不能把切换到别的对话误认为收到新答。
  if (
    target.previous &&
    target.previousConversation &&
    status.conversation &&
    target.previousConversation !== status.conversation
  )
    return "changedChat";
  return null;
}

const warnings = {
  missingRound: "没有本轮统一提问记录，请核对原问题和回答。",
  changedRound: "本轮提问已变更，请重新读取回答。",
  notTarget: "这个标签页没有参与本轮提问。",
  pending: "本轮提问还在发送，请稍后重试。",
  sendFailed: "本轮提问未成功发送到此标签页。",
  longQuestion: "原问题过长，未保留正文，请手动补充。",
  unknownQuestion: "本轮没有文字问题，请手动补充原问题。",
  busy: "该平台仍在生成回答，请稍后重新读取。",
  tooLarge: "问题或回答过长，无法核对完整内容。",
  unavailable: "无法确认当前页面的回答，请重新读取或手动核对。",
  differentQuestion: "页面最新问题与本轮原问题不一致，可能是单独追问。",
  empty: "尚未识别到本轮回答，请稍后重新读取。",
  stale: "回答与提问前相同，可能仍是上一轮的内容。",
  changed: "回答正文已变化，请核对最新内容。",
  missingBaseline: "缺少发送前的页面记录，无法排除上一轮回答。",
  receipt: "最新内容是互评或整合回复，请核对本轮初答。",
  changedChat: "页面已切换到其他对话，请核对本轮初答。",
};

export function checkAnswer(round, instanceId, text, status) {
  const reason = answerIssue(round, instanceId, text, status);
  if (reason) return warnings[reason];
  return round.hasAttachments ? "原提问含附件，互评材料只保留了原问题文字。" : null;
}
