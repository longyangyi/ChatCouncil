import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createRoundMonitor } from "../src/ui/council/monitor.js";
import { startRound, getRound, retainRounds } from "../src/ui/council/round.js";

const question = "本轮问题";
const response = (reply, patch = {}) => ({ reply, userText: question, busy: false, ...patch });
test.afterEach(() => retainRounds([]));

// 用虚拟时钟推进每个检测周期，不连接站点或模拟输入操作。
async function start(t, replies, options = {}) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const items = Object.keys(replies).map((instanceId) => ({
    instanceId,
    appId: instanceId,
    platform: "站点-" + instanceId,
  }));
  const pages = new Map(
    items.map((item) => [
      item.instanceId,
      { ...item, getReviewStatus: async () => response("历史回答") },
    ]),
  );
  const roundJob = startRound("test", question, [...pages.values()], {
    hasAttachments: options.hasAttachments,
  });
  await flush();
  for (const [instanceId, page] of pages) {
    page.getReviewStatus = async () => replies[instanceId];
    if (instanceId !== "pending")
      roundJob.onResult({ instanceId, result: { ok: instanceId !== "failed" } });
  }
  let latest;
  const ready = [];
  const updates = [];
  const countdowns = [];
  const limits = [];
  const stop = createRoundMonitor({
    round: getRound("test"),
    items,
    registry: pages,
    onUpdate: (state) => {
      latest = state;
      updates.push(state);
      options.update?.(state, stop);
    },
    onReady: (candidates) => ready.push(candidates),
    onCountdown: options.countdown ? (end) => countdowns.push(end) : undefined,
    onLimit: (end) => limits.push(end),
    automatic: options.automatic,
    waitMs: options.waitMs,
    intervalMs: 100,
    stableMs: 300,
    readTimeoutMs: 500,
  });
  t.after(stop);
  await flush();
  return {
    pages,
    roundJob,
    stop,
    ready,
    updates,
    countdowns,
    limits,
    get: () => latest,
    async jump(ms) {
      t.mock.timers.tick(ms);
      await flush();
    },
    async tick(n) {
      for (let index = 0; index < n; index++) {
        t.mock.timers.tick(100);
        await flush();
      }
    },
  };
}

test("慢站生成时两份稳定初答可先手选，生成恢复和短暂闪动重新计时，失败平台不入选", async (t) => {
  const replies = {
    a: response("A"),
    b: response("B", { userText: undefined }),
    c: response("暂时", { busy: true }),
    failed: null,
  };
  const m = await start(t, replies, { hasAttachments: true });
  await m.tick(3);
  assert.equal(m.get().a.state, "ready");
  assert.equal(m.get().b.state, "ready");
  assert.equal(m.get().c.state, "busy");
  assert.equal(m.get().failed.state, "failed");
  assert.equal(m.ready.length, 0);
  replies.c = response("闪动");
  replies.a = response("A", { busy: true });
  await m.tick(2);
  assert.equal(m.get().a.text, undefined);
  assert.equal(m.get().c.state, "reading");
  replies.c = response("最终回答");
  replies.a = response("完整A");
  await m.tick(3);
  assert.equal(m.ready.length, 0);
  await m.tick(2);
  assert.deepEqual(
    m.ready[0].map((c) => [c.id, c.name, c.text]),
    [
      ["a", "站点-a", "完整A"],
      ["b", "站点-b", "B"],
      ["c", "站点-c", "最终回答"],
    ],
  );
  await m.tick(20);
  assert.equal(m.ready.length, 1);
});

test("旧答、串题、协议票和无响应站点均不应触发投票，单一有效答不能自动开始", async (t) => {
  const m = await start(t, {
    a: response("最新"),
    b: response("历史回答"),
    c: response("OTHER", { userText: "其他问题" }),
    d: response("**REVIEW**：12345678ABCD"),
    e: new Promise(() => {}),
  });
  await m.tick(4);
  assert.equal(m.get().a.state, "ready");
  await m.tick(11);
  assert.equal(m.ready.length, 0);
  for (const id of "bcde") assert.equal(m.get()[id].state, "waiting");
  assert.equal(m.get().b.reason, "stale");
  assert.equal(m.get().c.reason, "differentQuestion");
  assert.equal(m.get().d.reason, "receipt");
  assert.equal(m.get().e.reason, "unavailable");
  assert.deepEqual(m.limits, []);
});

test("自动模式即使没有 UI 的倒计时回调，也只在两份稳定回答后启用等待时长", async (t) => {
  const m = await start(t, waitingForThird(), { waitMs: 1000, automatic: true });
  await m.tick(12);
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  assert.deepEqual(m.ready[0].map(item => item.id), ["a", "b"]);
  assert.equal(m.get().c.reason, "timeout");
});

test("初始为 pending 的目标需要等待真实发送回执，回调内取消即停", async (t) => {
  const m = await start(
    t,
    { a: response("A"), pending: response("B") },
    {
      update: (state, stop) => {
        if (state.pending.state === "ready") stop();
      },
    },
  );
  await m.tick(4);
  assert.equal(m.get().pending.state, "waiting");
  m.roundJob.onResult({ instanceId: "pending", result: { ok: true } });
  await m.tick(5);
  assert.equal(m.get().pending.state, "ready");
  const count = m.updates.length;
  await m.tick(22);
  assert.equal(m.updates.length, count);
  assert.equal(m.ready.length, 0);
});

test("上一轮的迟到响应在新提问后失效", async (t) => {
  const delayed = Promise.withResolvers();
  const m = await start(t, { a: response("A"), b: delayed.promise });
  await m.tick(3);
  const count = m.updates.length;
  startRound("test", "另一轮", []);
  delayed.resolve(response("B"));
  await m.tick(20);
  assert.equal(m.updates.length, count);
  assert.equal(m.ready.length, 0);
});

test("自动交接前复读，若刚开始续写，等待新正文稳定后再自动启动", async (t) => {
  const m = await start(t, { a: response("A"), b: response("B") });
  let reads = 1;
  m.pages.get("b").getReviewStatus = async () => response(++reads > 4 ? "追加后的完整回答" : "B");
  await m.tick(3);
  assert.equal(m.ready.length, 0);
  await m.tick(4);
  assert.equal(m.ready[0][1].text, "追加后的完整回答");
});

test("交接复核发现页面已切换时，撤销旧候选且不自动启动", async (t) => {
  const m = await start(t, { a: response("A"), b: response("B", { conversation: "/chat/a" }) });
  let reads = 1;
  m.pages.get("b").getReviewStatus = async () =>
    response("B", { conversation: ++reads > 4 ? "/chat/b" : "/chat/a" });
  await m.tick(5);
  assert.equal(m.get().b.state, "failed");
  assert.equal(m.get().b.reason, "changedChat");
  assert.equal(m.get().b.text, undefined);
  assert.equal(m.ready.length, 0);
});

const waitingForThird = () => ({
  a: response("A"),
  b: response("B"),
  c: response("生成中", { busy: true }),
});

test("两份初答稳定后默认等待五分钟，到期只交接已复核的完成者", async (t) => {
  const m = await start(t, waitingForThird(), { countdown: true });
  await m.tick(2);
  assert.deepEqual(m.countdowns, []);
  await m.tick(1);
  const end = Date.now() + 300000;
  assert.deepEqual(m.countdowns, [end]);
  await m.tick(2999);
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  assert.deepEqual(
    m.ready.map((group) => group.map((answer) => answer.id)),
    [["a", "b"]],
  );
  assert.equal(m.get().c.reason, "timeout");
  assert.deepEqual(m.countdowns, [end, 0]);
  assert.deepEqual(m.limits, [0]);
});

test("自定义等待 30 秒时延长相同时间，保留进度并撤销旧定时器", async (t) => {
  const m = await start(t, waitingForThird(), { countdown: true, waitMs: 30000 });
  m.stop.extend();
  assert.deepEqual(m.countdowns, []);
  await m.tick(3);
  const firstEnd = m.countdowns[0];
  await m.tick(250);
  m.stop.extend();
  assert.deepEqual(m.countdowns, [firstEnd, firstEnd + 30000]);
  await m.tick(349);
  assert.equal(Date.now(), firstEnd + 29900);
  assert.equal(m.get().a.state, "ready");
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  m.stop.extend();
  await m.tick(10);
  assert.equal(m.ready.length, 1);
  assert.deepEqual(m.countdowns, [firstEnd, firstEnd + 30000, 0]);
});

test("最后一站提前完成立即复核并启动，原倒计时不会重复交接", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true });
  await m.tick(3);
  const end = m.countdowns[0];
  replies.c = response("完成");
  await m.tick(4);
  assert.ok(Date.now() < end);
  assert.deepEqual(
    m.ready[0].map((answer) => answer.text),
    ["A", "B", "完成"],
  );
  assert.deepEqual(m.countdowns, [end, 0]);
  await m.tick(320);
  assert.equal(m.ready.length, 1);
});

test("续写撤销已确认候选，不足两份清空倒计时，重新稳定后从 30 秒开始", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true, waitMs: 30000 });
  await m.tick(5);
  const old = m.countdowns[0];
  replies.b = response("B", { busy: true });
  await m.tick(1);
  assert.deepEqual(m.countdowns, [old, 0]);
  assert.equal(m.get().b.text, undefined);
  assert.equal(m.get().b.state, "busy");
  await m.tick(20);
  replies.b = response("B 已完成续写");
  await m.tick(4);
  assert.equal(m.countdowns.at(-1), Date.now() + 30000);
  await m.tick(299);
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  assert.deepEqual(
    m.ready[0].map((answer) => answer.text),
    ["A", "B 已完成续写"],
  );
});

test("倒计时截止点撤销已关闭窗口，不能用先前快照自动启动", async (t) => {
  const m = await start(t, waitingForThird(), { countdown: true, waitMs: 30000 });
  await m.tick(302);
  m.pages.delete("a");
  await m.tick(1);
  assert.equal(m.get().a.state, "failed");
  assert.equal(m.get().a.reason, "changedChat");
  assert.equal(m.countdowns.at(-1), 0);
  assert.equal(m.ready.length, 0);
  m.stop();
  await m.tick(310);
  assert.equal(m.ready.length, 0);
});

test("截止复核仍在读取时点击延长，不得交接旧计时器中的候选", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true, waitMs: 30000 });
  await m.tick(302);
  const delayed = Promise.withResolvers();
  replies.a = delayed.promise;
  await m.tick(1);
  assert.equal(m.countdowns[0], Date.now());
  assert.equal(m.ready.length, 0);
  m.stop.extend();
  const extended = Date.now() + 30000;
  delayed.resolve(response("A"));
  await flush();
  assert.equal(m.countdowns.at(-1), extended);
  assert.equal(m.ready.length, 0);
  await m.tick(299);
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  assert.deepEqual(
    m.ready[0].map((item) => item.id),
    ["a", "b"],
  );
});

test("截止复核发现候选又在生成时撤回，取消后即使迟到的新回答也不能触发互评", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true, waitMs: 30000 });
  await m.tick(302);
  const delayed = Promise.withResolvers();
  replies.b = delayed.promise;
  await m.tick(1);
  assert.equal(m.ready.length, 0);
  delayed.resolve(response("续写", { busy: true }));
  await flush();
  assert.equal(m.get().b.state, "busy");
  assert.equal(m.get().b.text, undefined);
  assert.equal(m.countdowns.at(-1), 0);
  const pending = Promise.withResolvers();
  replies.b = pending.promise;
  await m.tick(1);
  m.stop();
  const updates = m.updates.length;
  pending.resolve(response("最终完成"));
  await m.tick(305);
  assert.equal(m.updates.length, updates);
  assert.equal(m.ready.length, 0);
});

test("运行时修改等待时长从此刻重新计时，延长也使用新设置", async (t) => {
  const m = await start(t, waitingForThird(), { countdown: true, waitMs: 5000 });
  await m.tick(3);
  assert.equal(m.countdowns.at(-1), Date.now() + 5000);
  await m.tick(15);
  m.stop.setWaitMs(2000);
  const changed = Date.now() + 2000;
  assert.equal(m.countdowns.at(-1), changed);
  await m.tick(16);
  m.stop.extend();
  assert.equal(m.countdowns.at(-1), changed + 2000);
  await m.tick(23);
  assert.equal(m.ready.length, 0);
  await m.tick(1);
  assert.equal(m.ready.length, 1);
  assert.equal(m.countdowns.at(-1), 0);
  assert.equal(m.limits.at(-1), 0);
  const before = [...m.countdowns];
  m.stop.setWaitMs(3000);
  m.stop.extend();
  assert.deepEqual(m.countdowns, before);
});

test("未凑齐两份前不计时，十分钟后第二站才完成也可从此时开始等待", async (t) => {
  const replies = { a: response("A"), b: response(""), c: response("生成", { busy: true }) };
  const m = await start(t, replies, { countdown: true, waitMs: 2000 });
  await m.tick(7);
  assert.equal(m.get().a.state, "ready");
  m.stop.setWaitMs(1500);
  m.stop.extend();
  await m.jump(600000);
  assert.equal(m.get().b.state, "waiting");
  assert.equal(m.get().c.state, "busy");
  assert.equal(m.ready.length, 0);
  assert.deepEqual(m.limits, []);
  assert.deepEqual(m.countdowns, []);
  replies.b = response("B");
  await m.jump(3000);
  await m.tick(3);
  assert.equal(m.countdowns.at(-1), Date.now() + 1500);
  await m.tick(15);
  assert.deepEqual(
    m.ready[0].map((item) => item.id),
    ["a", "b"],
  );
  assert.equal(m.limits.at(-1), 0);
});

test("手动模式长期等待无期限，恢复后收齐初答也不自动启动", async (t) => {
  const replies = { a: response("A"), b: response(""), c: response("半句", { busy: true }) };
  const m = await start(t, replies, { automatic: false, countdown: true, waitMs: 1000 });
  await m.tick(4);
  m.stop.extend();
  m.stop.setWaitMs(3000);
  await m.jump(3600000);
  assert.equal(m.get().a.state, "ready");
  assert.equal(m.get().b.state, "waiting");
  assert.equal(m.get().c.state, "busy");
  replies.b = response("完整的第二份回答");
  replies.c = response("完整的第三份回答");
  await m.jump(3000);
  await m.tick(4);
  assert.ok(Object.values(m.get()).every((seat) => seat.state === "ready"));
  await m.jump(3600000);
  assert.equal(m.ready.length, 0);
  assert.deepEqual(m.countdowns, []);
  assert.deepEqual(m.limits, []);
  replies.b = response("正在续写", { busy: true });
  await m.jump(3000);
  assert.equal(m.get().b.state, "busy");
  assert.equal(m.get().b.text, undefined);
  m.stop();
  const count = m.updates.length;
  replies.b = response("更新后的答案");
  await m.jump(3600000);
  assert.equal(m.updates.length, count);
  assert.deepEqual(m.limits, [0]);
  assert.equal(m.ready.length, 0);
});

test("长时间无变化时降低轮询频率，未响应只影响本次读取，停止后不再访问页面", async (t) => {
  const replies = { a: response("A"), b: new Promise(() => {}) };
  const m = await start(t, replies, { automatic: false });
  await m.tick(400);
  let reads = 0;
  m.pages.get("a").getReviewStatus = async () => { reads++; return replies.a; };
  await m.tick(300);
  assert.ok(reads > 0 && reads <= 11);
  assert.equal(m.get().b.state, "waiting");
  assert.equal(m.get().b.reason, "unavailable");
  replies.b = response("已恢复");
  await m.tick(50);
  assert.equal(m.get().b.state, "ready");
  assert.equal(m.ready.length, 0);
  m.stop();
  const last = reads;
  await m.jump(600000);
  assert.equal(reads, last);
});

test("手动模式单独追问时撤回候选，保留明确的发送失败和切换会话检查", async (t) => {
  const replies = { a: response("A"), b: response("B", {conversation:"/chat/a"}), failed:null };
  const m=await start(t, replies, {automatic:false, countdown:true});
  await m.tick(5);
  assert.equal(m.get().failed.reason,"sendFailed");
  replies.a=response("其他回答", {userText:"不同的问题"});
  replies.b=response("B", {conversation:"/chat/b"});
  await m.tick(2);
  assert.equal(m.get().a.reason,"differentQuestion");
  assert.equal(m.get().b.reason,"changedChat");
  assert.ok(Object.values(m.get()).every(seat=>!seat.text));
  assert.deepEqual(m.countdowns,[]);
  assert.equal(m.ready.length,0);
});

test("倒计时复核期间调整时长，新期限到达时必须重新复核原候选", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true, waitMs: 1000 });
  await m.tick(12);
  const delayed = Promise.withResolvers();
  replies.a = delayed.promise;
  await m.tick(1);
  assert.equal(m.countdowns.at(-1), Date.now());
  m.stop.setWaitMs(1400);
  assert.equal(m.countdowns.at(-1), Date.now() + 1400);
  delayed.resolve(response("A"));
  await flush();
  assert.equal(m.ready.length, 0);
  await m.tick(13);
  replies.a = response("A", { busy: true });
  await m.tick(1);
  assert.equal(m.ready.length, 0);
  assert.equal(m.countdowns.at(-1), 0);
  assert.equal(m.get().a.state, "busy");
});

test("截止时仍在等待第三次稳定采样的回答，即使稍后返回也不能入选", async (t) => {
  const replies = waitingForThird();
  const m = await start(t, replies, { countdown: true, waitMs: 1000 });
  await m.tick(8);
  replies.c = response("C");
  await m.tick(3);
  assert.equal(m.get().c.state, "reading");
  const delayed = Promise.withResolvers();
  replies.c = delayed.promise;
  await m.tick(2);
  delayed.resolve(response("C"));
  await flush();
  assert.equal(m.get().c.reason, "timeout");
  assert.equal(m.get().c.text, undefined);
  assert.deepEqual(
    m.ready.map((group) => group.map((item) => item.id)),
    [["a", "b"]],
  );
});
