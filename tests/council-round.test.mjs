import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAnswer,
  clearRound,
  getRound,
  isCouncilReceipt,
  retainRounds,
  startRound,
  subscribeRounds,
} from "../src/ui/council/round.js";
import { createBroadcast } from "../src/ui/dispatch/broadcast.js";
import { createDeferredDispatcher } from "../src/ui/dispatch/deferred.js";
import { createChatRegistry } from "../src/ui/stores/registry.js";
import { createChatStatus } from "../src/ui/stores/status.js";
import { createHubTasks } from "../src/ui/stores/tasks.js";
import { MAX_REPLY_LENGTH } from "../src/shared/reply-validation.js";

const page = (instanceId, reply) => ({
  appId: "Demo",
  instanceId,
  async getReviewStatus() {
    return { busy: false, reply };
  },
  async send() {
    return { ok: true, status: "executed" };
  },
});
const status = { busy: false, userText: "统一提问", reply: "本轮回复" };
const check = (round, patch = {}) => checkAnswer(round, "a", status.reply, { ...status, ...patch });
const sent = { instanceId: "a", result: { ok: true } };
test.afterEach(() => retainRounds([]));

test("统一发送按实例区分同一平台，拒绝旧回复、追问、忙碌和发送失败", async () => {
  const targets = [page("a", "原来的回答"), page("b")];
  targets[1].send = async () => {
    throw new Error("not ready");
  };
  const { broadcastMessage } = createBroadcast({
    registry: { all: () => targets },
    tasks: createHubTasks(),
  });
  const batch = startRound("work", status.userText, targets);
  const pending = getRound("work");
  assert.match(check(pending), /发送/);
  const outcomes = await broadcastMessage(
    status.userText,
    [],
    undefined,
    undefined,
    undefined,
    batch.onResult,
  );
  batch.finish();
  assert.deepEqual(
    outcomes.map(({ result }) => result.ok),
    [true, false],
  );
  const round = getRound("work");
  assert.equal(round.question, status.userText);
  assert.equal(pending.targets.get("a").state, "pending");
  assert.equal(check(round), null);
  assert.equal(check(round, { userText: "  统一提问\n" }), null);
  assert.match(check(round, { userText: "单独追问" }), /追问/);
  assert.match(check(round, { busy: true }), /生成/);
  assert.match(check(round, { reply: "原来的回答" }), /上一轮/);
  assert.match(check(round, { reply: "更新后的回复" }), /变化/);
  assert.match(check(round, { reply: undefined }), /尚未/);
  assert.equal(check(round, { userText: undefined }), null);
  assert.match(check(round, { error: "changed" }), /确认/);
  assert.match(checkAnswer(round, "b", status.reply, status), /未成功/);
  assert.match(checkAnswer(round, "c", status.reply, status), /没有参与/);
  assert.match(check(undefined), /没有/);
  assert.equal(JSON.stringify([...round.targets]).includes("原来的回答"), false);
});

test("不等待发送前快照，较迟返回的旧结果不会覆盖新问题或新对话", async () => {
  let reads = 0;
  const unsubscribe = subscribeRounds(() => reads++);
  const late = Promise.withResolvers();
  const first = startRound("work", "旧问题", [
    { instanceId: "a", getReviewStatus: () => late.promise },
  ]);
  const stale = getRound("work");
  const latest = startRound("work", status.userText, [page("a")]);
  latest.onResult(sent);
  first.onResult({ instanceId: "a", result: { ok: false } });
  late.resolve(status);
  await Promise.resolve();
  assert.match(check(stale), /变更/);
  assert.equal(check(getRound("work")), null);
  assert.ok(reads > 1);
  unsubscribe();
  const before = reads;
  startRound("other", "其他空间", [page("a")]);
  retainRounds(["work"]);
  assert.equal(getRound("other"), undefined);
  assert.equal(getRound("work").question, status.userText);
  clearRound("work");
  latest.finish();
  assert.equal(getRound("work"), undefined);
  assert.equal(reads, before);
});

test("外部调用先于页面挂载时，获取就绪快照后独立记录发送回执", async () => {
  const registry = createChatRegistry();
  const states = createChatStatus();
  const order = [];
  const target = page("a");
  const batch = startRound("launch", status.userText, [{ instanceId: "a" }], {
    registry,
    status: states,
  });
  const dispatch = createDeferredDispatcher({ registry, status: states });
  const done = Promise.withResolvers();
  dispatch(
    status.userText,
    [target],
    {
      onResult: batch.onResult,
      onComplete: () => {
        batch.finish();
        done.resolve();
      },
    },
    { settleMs: 0, timeoutMs: 300 },
  );
  await Promise.resolve();
  registry.register({
    ...target,
    async getReviewStatus() {
      order.push("read");
      return { busy: false };
    },
    async send() {
      order.push("send");
      return { ok: true, status: "executed" };
    },
  });
  states.set("a", { ready: true });
  await done.promise;
  assert.deepEqual(order, ["read", "send"]);
  assert.equal(check(getRound("launch")), null);
});

test("异常、未就绪与准备失败都不能造成错误的成功状态", async () => {
  const targets = [
    {
      ...page("a"),
      getReviewStatus() {
        throw Error("unavailable");
      },
    },
  ];
  const batch = startRound("work", status.userText, targets);
  batch.onResult(sent);
  assert.match(check(getRound("work")), /缺少/);
  const blocked = startRound("work", status.userText, targets);
  const { broadcastMessage } = createBroadcast({
    registry: { all: () => targets },
    tasks: createHubTasks(),
    isTargetUnready: () => true,
  });
  await broadcastMessage(status.userText, [], undefined, undefined, undefined, blocked.onResult);
  assert.match(check(getRound("work")), /未成功/);
  const cancelled = startRound("work", "附件准备失败", targets);
  cancelled.finish();
  assert.match(check(getRound("work")), /未成功/);
});

test("完整保留原题，不把超限问题或缺少附件的文字当作完整材料", async () => {
  const full = "文".repeat(MAX_REPLY_LENGTH);
  startRound("work", full, [page("a")]).onResult(sent);
  assert.equal(getRound("work").question, full);
  startRound("work", full + "余", [page("a")]).onResult(sent);
  assert.equal(getRound("work").question, "");
  assert.equal(getRound("work").truncated, true);
  assert.match(check(getRound("work")), /过长/);
  startRound("work", status.userText, [page("a")], { hasAttachments: true }).onResult(sent);
  await Promise.resolve();
  assert.match(check(getRound("work")), /附件/);
  assert.match(check(getRound("work"), { error: "tooLarge" }), /过长/);
  startRound("work", "", [page("a")], { hasAttachments: true }).onResult(sent);
  assert.match(check(getRound("work")), /没有文字/);
});

test("未暴露提问气泡时，发送成功且有新回答即可核对，空页面和缺少基线分开处理", async () => {
  const targets = [
    page("blank"),
    page("older", "第一轮回答"),
    page("same", "本轮回复"),
    { ...page("unknown"), getReviewStatus: async () => ({ busy: false, error: "unavailable" }) },
  ];
  const batch = startRound("a", status.userText, targets);
  await Promise.resolve();
  for (const { instanceId } of targets) batch.onResult({ ...sent, instanceId });
  batch.finish();
  const noBubble = { busy: false, reply: status.reply };
  const verify = (id, patch = {}) =>
    checkAnswer(getRound("a"), id, status.reply, { ...noBubble, ...patch });
  assert.equal(verify("blank"), null);
  assert.equal(verify("older"), null);
  assert.match(verify("older", { busy: true }), /生成/);
  assert.match(verify("older", { userText: "另一条单独追问" }), /追问/);
  assert.match(verify("same"), /上一轮/);
  assert.match(verify("unknown"), /缺少/);
});

test("折叠提问气泡的空格和零宽字符，不改写原问题或接受无关追问", async () => {
  const original = "调整  工作流程\n\t  有什么建议？";
  const batch = startRound("a", original, [page("a")]);
  await Promise.resolve();
  batch.onResult(sent);
  const round = getRound("a");
  assert.equal(round.question, original);
  assert.equal(check(round, { userText: "调整\u00a0工作流\u200b程 有什么建议？\n" }), null);
  assert.match(check(round, { userText: "调整  工作流程\n\t  有什么建议？再举例说明。" }), /追问/);
});

test("工具栏或说明文字前后的协议仍不可当作本轮初答", async () => {
  startRound("work", status.userText, [page("a")]).onResult(sent);
  await Promise.resolve();
  for (const raw of [
    "text\n复制代码\nREVIEW ABCDEF001122\nRANK A2 C3",
    "下面是结果\n\n```plaintext\nFINAL 12345678ABCD\nCOVER A2:AABBCCDDEEFF\n```",
    "\u200bINCOMPLETE 12345678ABCD",
  ]) {
    assert.ok(isCouncilReceipt(raw));
    assert.match(
      checkAnswer(getRound("work"), "a", raw, { ...status, reply: raw }),
      /互评或整合回复/,
    );
  }
  assert.equal(isCouncilReceipt("对比 REVIEW 和 FINAL 两种任务"), false);
});

test("自动核对区分首次跳转和已有对话切换，识别带 Markdown 和中文标点的旧票", async () => {
  const pages = ["first", "existing"].map((instanceId, index) => ({
    instanceId,
    getReviewStatus: async () => ({
      busy: false,
      reply: index ? "旧答案" : undefined,
      conversation: "/app",
    }),
  }));
  const send = startRound("thread", "统一提问", pages);
  for (const item of pages) send.onResult({ ...sent, instanceId: item.instanceId });
  await Promise.resolve();
  const round = getRound("thread");
  const inspect = (id) =>
    checkAnswer(round, id, status.reply, { ...status, conversation: "/app/new" });
  assert.equal(inspect("first"), null);
  assert.match(inspect("existing"), /其他对话/);
  assert.ok(isCouncilReceipt("**REVIEW**：ABCDEF001122"));
});
