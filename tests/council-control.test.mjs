import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createCouncil } from "../src/ui/council/session.js";
import { makeReview, parseReview, parseFinal } from "../src/ui/council/protocol.js";
import { createDelivery } from "../src/ui/council/transport.js";
import { DEFAULT_TIMES, normalizeTimes } from "../src/ui/council/timing.js";

const input = {
  question: "怎样给文档分类？",
  candidates: ["a", "b", "c"].map((id) => ({
    id,
    appId: id,
    conversation: "/chat/" + id,
    name: "平台 " + id,
    text: "原答 " + id,
  })),
};

function ballot(packet) {
  const entries = new Map(packet.entries.map((entry) => [entry.id, entry]));
  return [
    "REVIEW " + packet.token,
    "RANK " + input.candidates.map(({ id }) => entries.get(id).code).join(" "),
    ...packet.entries.map(({ code, checksum }) => `COMMENT ${code} ${checksum} 逻辑清晰`),
    "END REVIEW " + packet.token,
  ].join("\n");
}

function finalText(packet) {
  return [
    "FINAL " + packet.token,
    "COVER " + packet.entries.map(({ code, checksum }) => code + ":" + checksum).join(" "),
    "核准后的最终答案",
    "END FINAL " + packet.token,
  ].join("\n");
}

function clock(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  return async (milliseconds) => {
    t.mock.timers.tick(milliseconds);
    await flush();
  };
}

// 模拟站点不自动响应，也故意不取消旧 Promise，以便验证用户停止后迟到的回执。
function fixture(t, options) {
  const review = [];
  const final = [];
  const session = createCouncil((request) => {
    const { promise, resolve } = Promise.withResolvers();
    const { kind, packet } = request;
    const job = {
      ...request,
      pass() {
        const raw = kind === "review" ? ballot(packet) : finalText(packet);
        const parsed = kind === "review" ? parseReview(raw, packet) : parseFinal(raw, packet);
        assert.equal(parsed.ok, true);
        resolve({ ...parsed, raw });
      },
      fail(errorCode = "upload_unconfirmed") {
        resolve({ ok: false, errorCode });
      },
    };
    (kind === "review" ? review : final).push(job);
    return promise;
  }, options);
  t.after(session.cancel);
  const ids = (list) => list.map((job) => job.instanceId);
  return { session, review, final, ids };
}

test("只保留四项等待设置，旧参数不产生额外的截止时间", () => {
  assert.deepEqual(DEFAULT_TIMES, { initial: 300, review: 300, rank: 300, final: 300 });
  assert.deepEqual(normalizeTimes({ wait: 30, upload: 60, grace: 15 }), DEFAULT_TIMES);
  assert.deepEqual(normalizeTimes({ initial: 1, review: "3600", rank: 0, final: 1.7 }), {
    initial: 1, review: 3600, rank: 300, final: 300,
  });
});

test("默认手动模式收齐三票仍等待确认，选定者失败后不自动递补", async (t) => {
  const { session, review, final, ids } = fixture(t);
  const run = session.review(input);
  review.forEach((job) => job.pass());
  await run;
  assert.equal(session.get().phase, "decision");
  assert.equal(session.get().scores.validCount, 3);
  assert.equal(session.get().awaitingAuto, false);
  await session.confirm("a", true);
  assert.equal(final.length, 0);
  const writing = session.confirm("a");
  final[0].fail("timeout");
  await writing;
  assert.deepEqual(ids(final), ["a"]);
  assert.equal(session.get().problem, "finalFailed");
});

test("自动转手动保留在途票据，手动转自动按新的排名等待期执行，暂停会阻止旧计时回调", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true });
  const run = session.review(input);
  review[0].pass();
  await flush();
  session.setAutomatic(false);
  assert.ok(review.every((job) => !job.signal.aborted));
  review[1].pass();
  review[2].pass();
  await run;
  assert.equal(final.length, 0);
  session.setAutomatic(true);
  assert.equal(session.get().awaitingAuto, true);
  assert.equal(session.get().autoEnd, Date.now() + DEFAULT_TIMES.rank * 1000);
  await tick(1000);
  session.setTimes({ ...DEFAULT_TIMES, rank: 3 });
  assert.equal(session.get().autoEnd, Date.now() + 3000);
  session.hold();
  assert.equal(session.get().autoEnd, 0);
  await tick(3000);
  await session.confirm("a", true);
  assert.equal(final.length, 0);
  session.setAutomatic(false);
  session.setAutomatic(true);
  await tick(3000);
  const writing = session.confirm("a", true);
  assert.equal(final.length, 1);
  final[0].pass();
  await writing;
  assert.equal(session.get().phase, "done");
});

test("自动整合进行中转手动，不终止当前请求，也不向下一名重复发送", async (t) => {
  const { session, review, final, ids } = fixture(t, { automatic: true });
  const run = session.review(input);
  review.forEach((job) => job.pass());
  await flush();
  assert.equal(session.get().phase, "finalizing");
  session.setAutomatic(false);
  assert.equal(final[0].signal.aborted, false);
  final[0].fail("timeout");
  await run;
  assert.deepEqual(ids(final), ["a"]);
  assert.equal(session.get().phase, "decision");
  session.setAutomatic(true);
  assert.equal(session.get().awaitingAuto, false);
});

test("自动评审从请求开始计时，排队、上传和确认不重置时钟", async (t) => {
  const tick = clock(t);
  const { session, review } = fixture(t, { automatic: true, times: { review: 5 } });
  const run = session.review(input);
  const deadline = Date.now() + 5000;
  assert.ok(session.get().jobs.every((job) => job.deadline === deadline));
  const [a, b, c] = review;
  await tick(600);
  a.progress("queued");
  b.progress("uploading");
  await tick(1400);
  a.progress("uploading");
  assert.ok(review.every((job) => job.expiresAt() === deadline));
  session.extend(a.packet.token);
  assert.equal(a.expiresAt(), deadline + 5000);
  await tick(2999);
  a.progress("confirming");
  assert.ok(!b.signal.aborted && !c.signal.aborted);
  await tick(1);
  const [, uploading, opening] = session.get().jobs;
  assert.equal(uploading.errorCode, "uploadTimeout");
  assert.equal(uploading.failedAt, "uploading");
  assert.equal(opening.errorCode, "notReady");
  assert.ok(b.signal.aborted && c.signal.aborted);
  assert.equal(a.expiresAt(), deadline + 5000);
  b.pass();
  a.progress("waiting");
  await tick(4999);
  assert.equal(a.signal.aborted, false);
  await tick(1);
  await run;
  assert.equal(session.get().jobs[0].errorCode, "timeout");
  assert.ok(session.get().jobs.every((job) => job.deadline === 0));
  assert.equal(session.get().scores.validCount, 0);
});

test("等待阶段可定向延长，确认、生成、网页待手发共享同一次计时并分别报告原因", async (t) => {
  const tick = clock(t);
  const { session, review } = fixture(t, { automatic: true, times: { review: 6 } });
  const run = session.review(input);
  const [a, b, c] = review;
  for (const job of review) job.progress("confirming");
  await tick(500);
  a.progress("waiting");
  c.progress("manualSend");
  assert.equal(c.expiresAt(), b.expiresAt());
  session.setTimes({ review: 2 });
  session.extend(a.packet.token);
  assert.equal(a.expiresAt(), Date.now() + 4000);
  assert.equal(c.expiresAt(), Date.now() + 2000);
  await tick(2000);
  assert.equal(session.get().jobs[1].errorCode, "notConfirmed");
  assert.equal(session.get().jobs[2].errorCode, "notSubmitted");
  assert.equal(a.signal.aborted, false);
  await tick(2000);
  await run;
  assert.equal(session.get().jobs[0].errorCode, "timeout");
  assert.equal(session.get().scores.validCount, 0);
});

test("自动整合的时长从请求开始计算，修改后重算，延长使用当前整合时长", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true, times: { final: 8 } });
  const run = session.review(input);
  // 只保留一位合格评审，这样超时后不会自动发起另一次整合。
  review[0].pass();
  review[1].fail();
  review[2].fail();
  await run;
  const writing = session.confirm("a");
  const task = final[0];
  const end = Date.now() + 8000;
  assert.equal(task.expiresAt(), end);
  await tick(500);
  task.progress("uploading");
  await tick(500);
  task.progress("waiting");
  assert.equal(task.expiresAt(), end);
  session.setTimes({ final: 3, review: 9 });
  session.extend(review[0].packet.token);
  assert.equal(task.expiresAt(), Date.now() + 3000);
  session.extend(task.packet.token);
  assert.equal(session.get().attempts[0].deadline, Date.now() + 6000);
  await tick(5999);
  assert.equal(task.signal.aborted, false);
  await tick(1);
  await writing;
  assert.equal(session.get().attempts[0].errorCode, "timeout");
  assert.equal(session.get().scores.validCount, 1);
});

test("其他站收票时定向重传，不重复发给成功者，旧票和旧令牌不能补交", async (t) => {
  const { session, review, final, ids } = fixture(t, { automatic: true });
  const run = session.review(input);
  const [a, b, c] = review;
  a.pass();
  b.progress("uploading");
  b.fail();
  c.progress("waiting");
  await flush();
  const saved = session.get().jobs[0];
  session.recover("review", 1, b.packet.token);
  session.recover("review", 1, b.packet.token);
  const retry = review[3];
  assert.deepEqual(ids(review), ["a", "b", "c", "b"]);
  assert.equal(session.get().jobs[0], saved);
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(retry.receiveOnly, false);
  assert.notEqual(retry.packet.token, b.packet.token);
  assert.deepEqual(retry.retryOf, { filename: b.packet.filename, prompt: b.packet.prompt });
  assert.equal(
    session.submitManual("review", 1, ballot(b.packet), b.packet.token).errorCode,
    "expired",
  );
  assert.equal(
    session.submitManual("review", 1, ballot(b.packet), retry.packet.token).errorCode,
    "token",
  );
  c.pass();
  await flush();
  assert.equal(session.get().scores.validCount, 2);
  assert.equal(session.get().phase, "reviewing");
  assert.equal(final.length, 0);
  const manual = ballot(retry.packet);
  assert.equal(session.submitManual("review", 1, manual, retry.packet.token).ok, true);
  assert.equal(retry.signal.aborted, true);
  retry.fail();
  await flush();
  assert.equal(session.get().jobs[1].manual, true);
  assert.equal(session.get().scores.validCount, 3);
  assert.equal(final.length, 1);
  final[0].pass();
  await run;
  assert.equal(session.get().phase, "done");
});

test("定向重试若被遗留附件阻止，下一次清理仍指向原来的文件", async (t) => {
  const { session, review } = fixture(t);
  const run = session.review(input);
  review[0].fail("upload_pending");
  review[1].pass();
  review[2].pass();
  await run;
  const retry = session.recover("review", 0, review[0].packet.token);
  review[3].fail("upload_cleanup_required");
  await retry;
  const next = session.recover("review", 0, review[3].packet.token);
  assert.deepEqual(review[4].retryOf, review[3].retryOf);
  assert.notEqual(review[4].packet.token, review[3].packet.token);
  review[4].pass();
  await next;
  assert.equal(session.get().scores.validCount, 3);
});

test("手动上传后只收取本次回复，评审与整合均不会再次提交 TXT", async (t) => {
  const tick = clock(t);
  const sent = [];
  const replies = new Map();
  const handles = new Map(
    input.candidates.map(({ id, appId, conversation }) => [
      id,
      {
        appId,
        async getReviewStatus() {
          return { busy: false, conversation, reply: replies.get(id) };
        },
        async send(payload) {
          sent.push([id, payload.files[0].name]);
          return { ok: false, error: { type: "attachFailed", detail: "upload_rejected" } };
        },
      },
    ]),
  );
  const send = createDelivery(handles, { get: () => ({ ready: true }), readySince: () => 0 });
  const session = createCouncil(send);
  t.after(session.cancel);
  await session.review(input);
  assert.equal(sent.length, 3);
  assert.ok(session.get().jobs.every((job) => job.errorCode === "upload_rejected"));
  const [{ packet }] = session.get().jobs;
  replies.set("a", ballot(makeReview(input)));
  const reading = session.recover("review", 0, packet.token, true);
  await flush();
  assert.equal(session.get().jobs[0].receiveOnly, true);
  assert.equal(session.get().jobs[0].packet, packet);
  for (let i = 0; i < 4; i++) await tick(900);
  assert.equal(session.get().jobs[0].stage, "waiting", "旧票不能提前结束收取");
  replies.set("a", ballot(packet));
  for (let i = 0; i < 4; i++) await tick(900);
  await reading;
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(sent.length, 3);
  await session.confirm("a");
  assert.equal(sent.length, 4);
  const [attempt] = session.get().attempts;
  assert.equal(attempt.errorCode, "upload_rejected");
  const finalRead = session.recover("final", 0, attempt.packet.token, true);
  await flush();
  assert.equal(session.get().attempts[0].receiveOnly, true);
  await tick(900);
  assert.equal(session.get().attempts[0].stage, "waiting");
  replies.set("a", finalText(attempt.packet));
  for (let i = 0; i < 4; i++) await tick(900);
  await finalRead;
  assert.equal(session.get().final.text, "核准后的最终答案");
  assert.equal(sent.length, 4);
});

test("自动模式中定向重试整合只重传指定平台，不重投评审，不自动改投其它平台", async (t) => {
  const { session, review, final, ids } = fixture(t);
  const run = session.review(input);
  review.forEach((job) => job.pass());
  await run;
  const writing = session.confirm("a");
  final[0].fail("upload_timeout");
  await writing;
  session.setAutomatic(true);
  const old = final[0].packet;
  const retry = session.recover("final", 0, old.token);
  assert.deepEqual(ids(final), ["a", "a"]);
  assert.equal(review.length, 3);
  assert.notEqual(final[1].packet.token, old.token);
  assert.equal(final[1].retryOf.filename, old.filename);
  assert.equal(session.submitManual("final", 0, finalText(old), old.token).errorCode, "expired");
  final[1].fail("notConfirmed");
  await retry;
  assert.equal(session.get().phase, "decision");
  assert.equal(final.length, 2);
  const current = final[1].packet;
  assert.equal(session.submitManual("final", 0, finalText(current), current.token).ok, true);
  assert.equal(session.get().phase, "done");
  assert.equal(session.get().final.id, "a");
});

test("取消后立即重读同一标识，旧任务清理不能移除新控制器", async (t) => {
  const tick = clock(t);
  const { session, review } = fixture(t, { automatic: true, times: { review: 5 } });
  const first = session.review(input);
  session.cancel();
  const { token } = review[0].packet;
  const reading = session.recover("review", 0, token, true);
  const current = review.at(-1);
  assert.equal(current.receiveOnly, true);
  current.progress("waiting");
  await first;
  await flush();
  session.extend(token);
  assert.equal(current.expiresAt(), Date.now() + 10000);
  await tick(5000);
  assert.equal(current.signal.aborted, false);
  session.skip(token);
  assert.equal(current.signal.aborted, true);
  await reading;
  assert.equal(session.get().jobs[0].errorCode, "cancelled");
});

test("手工补交必须完整匹配当前材料。无效粘贴保留接收任务，有效票后旧返回值失效", async (t) => {
  const { session, review } = fixture(t);
  const run = session.review(input);
  const [a, b, c] = review;
  const original = ballot(a.packet);
  const short = original.replace(/^RANK (\S+) (\S+) \S+$/m, "RANK $1 $2");
  assert.equal(session.submitManual("review", 0, short, a.packet.token).errorCode, "rank");
  assert.equal(a.signal.aborted, false);
  assert.equal(session.submitManual("review", 0, original, a.packet.token).ok, true);
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(session.submitManual("review", 0, original, a.packet.token).errorCode, "expired");
  a.progress("uploading");
  a.fail("upload_missing");
  b.pass();
  c.fail();
  await run;
  assert.equal(session.get().jobs[0].stage, "valid");
  assert.equal(session.get().jobs[0].manual, true);
  assert.equal(session.get().scores.validCount, 2);
});

test("补交排名等待期内关闭自动模式，旧的自动确认回调不应投递", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true, times: { rank: 2 } });
  const run = session.review({ ...input, deferOnFailure: true });
  review[0].pass();
  review[1].pass();
  review[2].fail();
  await run;
  const { autoEnd, awaitingAuto } = session.get();
  assert.equal(awaitingAuto, true);
  await tick(1000);
  session.setAutomatic(false);
  await tick(autoEnd - Date.now());
  await session.confirm("a", true);
  assert.equal(final.length, 0);
  assert.equal(session.get().awaitingAuto, false);
  assert.equal(session.get().autoEnd, 0);
  const writing = session.confirm("a");
  final[0].pass();
  await writing;
  assert.equal(session.get().final.id, "a");
});

test("手动评审和整合全程无倒计时，修改时长不启动计时，停止仍能取消", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { times: { review: 2, final: 2 } });
  const run = session.review(input);
  const noTimers = (tasks, jobs) => {
    assert.ok(tasks.every((task) => task.expiresAt() === Infinity && !task.signal.aborted));
    assert.ok(jobs.every((job) => job.deadline === 0));
  };
  for (const stage of ["opening", "queued", "uploading", "confirming", "manualSend", "waiting"]) {
    review.forEach((job) => job.progress(stage));
    session.extend(review[0].packet.token);
    await tick(3600000);
    noTimers(review, session.get().jobs);
  }
  session.setTimes({ review: 1, final: 1 });
  noTimers(review, session.get().jobs);
  review.forEach((job) => job.pass());
  await run;
  assert.equal(session.get().phase, "decision");
  assert.equal(session.get().autoEnd, 0);
  assert.equal(final.length, 0);
  const writing = session.confirm("a");
  final[0].progress("waiting");
  session.extend(final[0].packet.token);
  await tick(3600000);
  noTimers(final, session.get().attempts);
  session.cancel();
  await writing;
  assert.equal(final[0].signal.aborted, true);
  assert.equal(session.get().phase, "cancelled");
});

test("在途请求自动转手动撤销旧计时，重新启用自动后从现在起算", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true, times: { review: 2, final: 4 } });
  const run = session.review(input);
  review[0].progress("uploading");
  review[1].progress("waiting");
  review[2].pass();
  await tick(1500);
  session.setAutomatic(false);
  assert.ok(session.get().jobs.every((job) => job.deadline === 0));
  assert.equal(review[0].expiresAt(), Infinity);
  session.setTimes({ review: 5, final: 4 });
  await tick(300000);
  assert.equal(session.get().phase, "reviewing");
  assert.equal(review[1].signal.aborted, false);
  session.setAutomatic(true);
  const end = Date.now() + 5000;
  assert.deepEqual(session.get().jobs.map((job) => job.deadline), [end, end, 0]);
  await tick(1000);
  session.setTimes({ review: 5, final: 6 });
  assert.equal(review[1].expiresAt(), end);
  review[0].pass();
  review[1].pass();
  await flush();
  assert.equal(session.get().phase, "finalizing");
  assert.equal(final[0].expiresAt(), Date.now() + 6000);
  session.setAutomatic(false);
  await tick(1000000);
  assert.equal(final[0].expiresAt(), Infinity);
  assert.equal(session.get().attempts[0].deadline, 0);
  session.setAutomatic(true);
  assert.equal(final[0].expiresAt(), Date.now() + 6000);
  final[0].pass();
  await run;
  assert.equal(session.get().phase, "done");
  assert.equal(final.length, 1);
});

test("修改当前评审时间会替换旧时限，修改其他阶段不影响在途评审", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true, times: { review: 2 } });
  const run = session.review(input);
  const [a, b, c] = review;
  a.progress("uploading");
  b.pass();
  c.pass();
  await tick(1500);
  session.setTimes({ review: 5 });
  const revised = Date.now() + 5000;
  await tick(1000);
  assert.equal(a.signal.aborted, false);
  session.setTimes({ initial: 9, review: 5, rank: 11, final: 3 });
  assert.equal(a.expiresAt(), revised);
  a.progress("waiting");
  await tick(3999);
  assert.equal(a.signal.aborted, false);
  a.pass();
  await flush();
  assert.equal(session.get().scores.validCount, 3);
  assert.equal(session.get().phase, "finalizing");
  assert.equal(session.get().autoEnd, 0);
  final[0].pass();
  await run;
});

test("自动模式部分失败且两票有效时等待排名阶段，延时修改以新值为准", async (t) => {
  const tick = clock(t);
  const { session, review, final } = fixture(t, { automatic: true, times: { rank: 4 } });
  const run = session.review({ ...input, deferOnFailure: true });
  review[0].pass();
  review[1].pass();
  review[2].fail();
  await run;
  assert.equal(session.get().phase, "decision");
  assert.equal(session.get().awaitingAuto, true);
  assert.equal(session.get().autoEnd, Date.now() + 4000);
  await tick(2000);
  session.setTimes({ rank: 6 });
  const revised = Date.now() + 6000;
  assert.equal(session.get().autoEnd, revised);
  await tick(2000);
  assert.equal(final.length, 0);
  session.setTimes({ rank: 6, review: 8 });
  assert.equal(session.get().autoEnd, revised);
  await tick(4000);
  // 浏览器由排名面板触发到期回调，此处通过同一接口交接给调度器。
  const writing = session.confirm("a", true);
  assert.equal(final.length, 1);
  final[0].pass();
  await writing;
  assert.equal(session.get().phase, "done");
});

// 运用真实交付器。仅模拟页面 API，交给 transport 判断是否已发送、是否有本轮回执。
function deliveryFixture(t, options) {
  const tick = clock(t);
  const sent = [];
  const pages = input.candidates.map(({ appId, conversation }) => ({
    appId,
    state: { ready: true },
    status: { busy: false, conversation },
    reads: 0,
    async getReviewStatus() {
      this.reads++;
      return this.status;
    },
    async send({ files }) {
      sent.push([appId, files[0].name]);
      return { ok: true, status: "executed", attached: true };
    },
  }));
  const registry = new Map(pages.map((page) => [page.appId, page]));
  const deliver = createDelivery(registry, {
    get: (id) => registry.get(id).state,
    readySince: () => 0,
  });
  const session = createCouncil(deliver, options);
  t.after(session.cancel);
  async function poll(count) {
    // 每次只推进一次轮询，让异步页面读取在下一次检查之前完成。
    for (let i = 0; i < count; i++) await tick(900);
  }
  return { session, pages, sent, tick, poll };
}

test("手动模式持续等候空编辑器、未提交草稿和旧票，长时间分段生成后才计入本轮", async (t) => {
  const { session, pages, sent, poll } = deliveryFixture(t);
  const run = session.review(input);
  await flush();
  const packets = session.get().jobs.map(({ packet }) => packet);
  assert.equal(sent.length, 3);
  pages[0].status.composer = "pending";
  pages[1].status.composer = "empty";
  pages[2].status.reply = ballot(makeReview(input));
  await poll(350);
  assert.deepEqual(session.get().jobs.map((job) => job.stage), ["manualSend", "confirming", "confirming"]);
  assert.ok(session.get().jobs.every((job) => job.deadline === 0));
  assert.ok(pages.every((page) => page.reads >= 300));
  for (const [i, page] of pages.entries()) {
    page.status.reply = ballot(packets[i]).split("\n").slice(0, -1).join("\n");
  }
  await poll(28);
  assert.ok(session.get().jobs.every((job) => job.stage === "waiting"));
  pages.forEach((page, i) => {
    page.status.reply = ballot(packets[i]);
  });
  pages[2].status.busy = true;
  await poll(4);
  assert.equal(session.get().scores.validCount, 2);
  assert.equal(session.get().phase, "reviewing");
  pages[2].status.busy = false;
  await poll(4);
  await run;
  assert.equal(session.get().scores.validCount, 3);
  assert.equal(session.get().phase, "decision");
  assert.equal(sent.length, 3);

  const writing = session.confirm("a");
  await flush();
  const [{ packet }] = session.get().attempts;
  pages[0].status.reply = finalText(packet).split("\n").slice(0, -1).join("\n");
  await poll(350);
  assert.equal(session.get().attempts[0].stage, "waiting");
  assert.equal(session.get().attempts[0].deadline, 0);
  pages[0].status.reply = finalText(packet);
  await poll(4);
  await writing;
  assert.equal(session.get().final.text, "核准后的最终答案");
  assert.equal(sent.length, 4);
});

test("仅读回执从自动切到手动可跨过旧期限，停止后不再轮询或接收迟到票", async (t) => {
  const { session, pages, sent, poll } = deliveryFixture(t, {
    automatic: true, times: { review: 2 },
  });
  const run = session.review(input);
  await flush();
  await poll(3);
  await run;
  assert.ok(session.get().jobs.every((job) => job.errorCode === "notConfirmed"));
  const { packet } = session.get().jobs[0];
  const reading = session.recover("review", 0, packet.token, true);
  await flush();
  const job = session.get().jobs[0];
  assert.equal(job.deadline, Date.now() + 2000);
  assert.equal(job.receiveOnly, true);
  pages[0].status.reply = ballot(makeReview(input));
  await poll(1);
  session.setAutomatic(false);
  await poll(350);
  assert.equal(session.get().jobs[0].stage, "waiting");
  assert.equal(session.get().jobs[0].deadline, 0);
  const reads = pages[0].reads;
  session.cancel();
  pages[0].status.reply = ballot(packet);
  await poll(4);
  await reading;
  assert.equal(pages[0].reads, reads);
  assert.equal(session.get().phase, "cancelled");
  assert.equal(session.get().jobs[0].errorCode, "cancelled");
  assert.equal(session.get().scores.validCount, 0);
  assert.equal(sent.length, 3);
});

test("手动等待不掩盖页面加载、连接和附件上传错误，提交失败不进入回执轮询", async (t) => {
  const { session, pages, tick } = deliveryFixture(t);
  pages[0].state.ready = false;
  pages[1].status = { error: "unavailable" };
  let attempts = 0;
  pages[2].send = () => {
    attempts++;
    return new Promise(() => {});
  };
  const run = session.review(input);
  await flush();
  for (let i = 0; i < 80; i++) await tick(250);
  assert.deepEqual(session.get().jobs.map((job) => job.errorCode), ["notReady", "unavailable", undefined]);
  assert.equal(session.get().jobs[2].stage, "uploading");
  await tick(135000);
  await run;
  assert.equal(attempts, 1);
  assert.equal(session.get().jobs[2].errorCode, "uploadTimeout");
  assert.deepEqual(pages.map((page) => page.reads), [0, 2, 1]);
  assert.equal(session.get().scores.validCount, 0);
  assert.equal(session.get().awaitingAuto, false);
  assert.equal(session.get().attempts.length, 0);
});
