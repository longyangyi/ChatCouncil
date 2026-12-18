import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createDelivery } from "../src/ui/council/transport.js";
import { createCouncil } from "../src/ui/council/session.js";
import { parseFinal, parseReview } from "../src/ui/council/protocol.js";

function round(ids = "abc") {
  return {
    question: "哪种方法更合适？",
    candidates: Array.from(ids, (id) => ({
      id,
      appId: "site-" + id,
      name: "平台 " + id,
      text: "完整原答 " + id,
    })),
  };
}

// 模拟网页按自己收到的编号回执。通过真实解析器入账，避免绕过任务标识和缺项校验。
function ballot(packet, order) {
  const { token, entries } = packet;
  const codes = new Map(entries.map(({ id, code }) => [id, code]));
  return [
    `REVIEW ${token}`,
    "RANK " + Array.from(order, (id) => codes.get(id)).join(" "),
    ...entries.map(({ code, checksum }) => `COMMENT ${code} ${checksum} 思路可行，缺少论据。`),
    `END REVIEW ${token}`,
  ].join("\n");
}

function synthesis(packet, text = "整合后的结论") {
  const checks = packet.entries.map(({ code, checksum }) => `${code}:${checksum}`);
  return [
    `FINAL ${packet.token}`,
    "COVER " + checks.join(" "),
    text,
    `END FINAL ${packet.token}`,
  ].join("\n");
}

function simulate({ review, final = (packet) => synthesis(packet) }) {
  const calls = { review: [], final: [] };
  const session = createCouncil(
    async (job) => {
      const { kind, packet, candidate, progress } = job;
      calls[kind].push(job);
      progress("uploading");
      progress("waiting");
      const raw =
        kind === "review"
          ? await review(packet, candidate.id, job)
          : await final(packet, candidate.id, job);
      const parse = kind === "review" ? parseReview : parseFinal;
      return { ...parse(raw, packet), raw };
    },
    { automatic: true },
  );
  return { session, calls };
}

const recipients = (requests) => requests.map(({ candidate }) => candidate.id);
const incomplete = (packet) => "INCOMPLETE " + packet.token;

// d 的排名缺一项，e 的校验码错误。三张有效票仍把 e、d 的原答排在前两位。
function fiveWayReview(packet, id) {
  if (id === "d") return ballot(packet, "eabc");
  const raw = ballot(packet, "edabc");
  if (id !== "e") return raw;
  const checksum = packet.entries[0].checksum;
  const wrong = (checksum[0] === "A" ? "B" : "A") + checksum.slice(1);
  return raw.replace(checksum, wrong);
}

test("五位参与者收到三张有效票，失格者保留得分但不能整合", async () => {
  const { session, calls } = simulate({ review: fiveWayReview });
  const input = round("abcde");
  await session.review(input);
  const { phase, scores, jobs, final } = session.get();
  assert.equal(phase, "done");
  assert.deepEqual(
    jobs.map((job) => job.errorCode),
    [undefined, undefined, undefined, "rank", "check"],
  );
  assert.equal(scores.required, 2);
  assert.equal(scores.validCount, 3);
  assert.deepEqual(
    scores.rows.map((row) => [row.id, row.score, row.eligible]),
    [
      ["e", 15, false],
      ["d", 12, false],
      ["a", 9, true],
      ["b", 6, true],
      ["c", 3, true],
    ],
  );
  assert.equal(scores.winnerId, "a");
  assert.deepEqual(recipients(calls.final), ["a"]);
  assert.equal(final.id, "a");
  assert.equal(final.instanceId, jobs.find((job) => job.id === final.id).instanceId);
  assert.ok(calls.review.every((job) => job.instanceId === job.candidate.id));
  const { content } = calls.final[0].packet;
  assert.equal(content.match(/^BALLOT \d+$/gm).length, 3);
  for (const { text } of input.candidates) assert.ok(content.includes(text));
});

test("五位评审只收到两张有效票也能自动整合，附件保留五份初答和两张票", async () => {
  const { session, calls } = simulate({
    review: (packet, id) => ("ab".includes(id) ? ballot(packet, "abcde") : incomplete(packet)),
  });
  const input = round("abcde");
  await session.review(input);
  const state = session.get();
  assert.equal(state.phase, "done");
  assert.equal(state.scores.validCount, 2);
  assert.equal(state.scores.winnerId, "a");
  assert.deepEqual(recipients(calls.final), ["a"]);
  const { content } = calls.final[0].packet;
  assert.equal(content.match(/^BALLOT /gm).length, 2);
  for (const { text } of input.candidates) assert.ok(content.includes(text));
});

test("仅一张有效票时等待手动确认，只允许当前合格首名负责整合", async () => {
  const { session, calls } = simulate({
    review: (packet, id) => (id === "b" ? ballot(packet, "abcde") : incomplete(packet)),
  });
  await session.review(round("abcde"));
  const state = session.get();
  assert.equal(state.phase, "decision");
  assert.equal(state.scores.validCount, 1);
  assert.equal(state.scores.leaderId, "b");
  assert.equal(state.scores.winnerId, null);
  await session.confirm("a");
  assert.equal(calls.final.length, 0);
  await session.confirm("b");
  assert.equal(session.get().phase, "done");
  assert.deepEqual(recipients(calls.final), ["b"]);
  assert.equal(calls.final[0].packet.content.match(/^BALLOT /gm).length, 1);
});

test("零票禁止确认，手工补交有效票后可以确认，拒绝过期和重复补交", async () => {
  const { session, calls } = simulate({ review: incomplete });
  await session.review(round());
  const old = session.get().jobs[0].packet;
  await session.review(round());
  await session.confirm();
  assert.equal(calls.final.length, 0);
  const packet = session.get().jobs[0].packet;
  const raw = ballot(packet, "abc");
  assert.equal(session.submitManual("review", 0, ballot(old, "abc")).errorCode, "token");
  assert.equal(session.submitManual("review", 0, raw, old.token).errorCode, "expired");
  assert.equal(session.submitManual("review", 0, raw, packet.token).ok, true);
  assert.equal(session.submitManual("review", 0, raw, packet.token).ok, false);
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(session.get().phase, "decision");
  await session.confirm("a");
  assert.deepEqual(recipients(calls.final), ["a"]);
});

test("失败时可暂停自动整合，重试期间保留实时计分，只替换失败任务", async () => {
  const gate = Promise.withResolvers();
  let retrying = false;
  const { session, calls } = simulate({
    review: async (packet, id) => {
      if (id !== "c") return ballot(packet, "abc");
      if (!retrying) return incomplete(packet);
      await gate.promise;
      return ballot(packet, "bac");
    },
  });
  await session.review({ ...round(), deferOnFailure: true });
  const first = session.get();
  assert.equal(first.phase, "decision");
  assert.equal(first.awaitingAuto, true);
  assert.equal(first.scores.validCount, 2);
  session.hold();
  assert.equal(session.get().awaitingAuto, false);
  assert.equal(calls.final.length, 0);
  retrying = true;
  const run = session.retry();
  const during = session.get();
  assert.equal(during.phase, "reviewing");
  assert.deepEqual(during.scores, first.scores);
  assert.deepEqual(recipients(calls.review), ["a", "b", "c", "c"]);
  assert.equal(during.jobs[0].packet, first.jobs[0].packet);
  assert.equal(during.jobs[1].packet, first.jobs[1].packet);
  assert.notEqual(during.jobs[2].packet.token, first.jobs[2].packet.token);
  const prior = first.jobs[2].packet;
  assert.equal(
    session.submitManual("review", 2, ballot(prior, "abc"), prior.token).errorCode,
    "expired",
  );
  gate.resolve();
  await run;
  const second = session.get();
  assert.equal(second.scores.validCount, 3);
  assert.deepEqual(second.scores.mainLeaders, ["a"]);
  assert.deepEqual(second.scores.peerLeaders, ["b"]);
  assert.equal(second.scores.disputed, true);
  assert.equal(second.scores.winnerId, "a");
  assert.equal(second.phase, "done");
  assert.deepEqual(recipients(calls.final), ["a"]);
});

test("评审中每张新票立即更新得分，确认后冻结排名并忽略所有迟到回执", async () => {
  const votes = Array.from({ length: 3 }, () => Promise.withResolvers());
  const finalGate = Promise.withResolvers();
  const { session, calls } = simulate({
    review: (_, id) => votes["abc".indexOf(id)].promise,
    final: async (packet) => {
      await finalGate.promise;
      return synthesis(packet);
    },
  });
  const timeline = [];
  const unsubscribe = session.subscribe(() => {
    const count = session.get().scores?.validCount;
    if (count && count !== timeline.at(-1)) timeline.push(count);
  });
  const voting = session.review(round());
  const [a, b, c] = calls.review;
  votes[1].resolve(ballot(b.packet, "bac"));
  await flush();
  assert.equal(session.get().phase, "reviewing");
  assert.equal(session.get().scores.leaderId, "b");
  assert.equal(session.get().scores.validCount, 1);
  votes[0].resolve(ballot(a.packet, "abc"));
  await flush();
  assert.deepEqual(timeline, [1, 2]);
  const snapshot = session.get().scores;
  assert.equal(snapshot.leaderId, "a");
  assert.equal(snapshot.rows[0].score, 5);
  assert.equal(calls.final.length, 0);
  await session.confirm("b");
  assert.equal(c.signal.aborted, false);
  const writing = session.confirm("a");
  assert.equal(session.get().phase, "finalizing");
  assert.equal(c.signal.aborted, true);
  assert.equal(session.get().jobs[2].errorCode, "closedVote");
  assert.equal(calls.final[0].packet.content.match(/^BALLOT /gm).length, 2);
  const late = ballot(c.packet, "cba");
  assert.equal(session.submitManual("review", 2, late, c.packet.token).ok, false);
  c.progress("waiting");
  votes[2].resolve(late);
  await voting;
  await flush();
  assert.deepEqual(session.get().scores, snapshot);
  assert.equal(session.get().jobs[2].stage, "failed");
  await session.confirm("a");
  finalGate.resolve();
  await writing;
  assert.equal(session.get().phase, "done");
  assert.deepEqual(recipients(calls.final), ["a"]);
  assert.deepEqual(timeline, [1, 2]);
  unsubscribe();
});

test("投票进行中补交只取消目标请求，旧票不能覆盖补交，单项跳过不影响其它站点", async () => {
  const held = Promise.withResolvers();
  const { session, calls } = simulate({
    review: async (packet, id) => {
      await held.promise;
      return ballot(packet, "cba");
    },
  });
  const run = session.review(round());
  const [a, b, c] = calls.review;
  assert.equal(
    session.submitManual("review", 0, ballot(b.packet, "abc"), a.packet.token).ok,
    false,
  );
  assert.equal(a.signal.aborted, false);
  assert.equal(session.submitManual("review", 0, ballot(a.packet, "abc"), a.packet.token).ok, true);
  assert.ok(a.signal.aborted);
  assert.ok(!b.signal.aborted && !c.signal.aborted);
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(session.get().phase, "reviewing");
  session.skip(c.packet.token);
  assert.equal(c.signal.aborted, true);
  assert.equal(b.signal.aborted, false);
  held.resolve();
  await run;
  const state = session.get();
  assert.equal(state.jobs[0].manual, true);
  assert.deepEqual(state.jobs[0].ranking, ["a", "b", "c"]);
  assert.equal(state.jobs[2].errorCode, "cancelled");
  assert.equal(state.scores.validCount, 2);
  assert.equal(state.phase, "done");
});

test("提前确认一张手工票并在整合中补交，网页迟到的最终正文不能回写", async () => {
  const votes = Promise.withResolvers();
  const finalGate = Promise.withResolvers();
  const { session, calls } = simulate({
    review: async (packet) => {
      await votes.promise;
      return ballot(packet, "cba");
    },
    final: async (packet) => {
      await finalGate.promise;
      return synthesis(packet, "迟到的结果");
    },
  });
  const reviewing = session.review(round());
  const { packet } = calls.review[1];
  assert.equal(session.submitManual("review", 1, ballot(packet, "bca"), packet.token).ok, true);
  const writing = session.confirm("b");
  const attempt = calls.final[0];
  assert.equal(session.get().phase, "finalizing");
  const raw = synthesis(attempt.packet, "人工确认的最终正文");
  assert.equal(session.submitManual("final", 0, raw, "expired").ok, false);
  assert.equal(attempt.signal.aborted, false);
  assert.equal(session.submitManual("final", 0, raw, attempt.packet.token).ok, true);
  assert.equal(attempt.signal.aborted, true);
  assert.ok(calls.review.every((job) => job.signal.aborted));
  finalGate.resolve();
  votes.resolve();
  await Promise.all([writing, reviewing]);
  await flush();
  assert.equal(session.get().phase, "done");
  assert.equal(session.get().final.text, "人工确认的最终正文");
  assert.equal(session.get().attempts[0].manual, true);
  assert.deepEqual(recipients(calls.final), ["b"]);
});

test("停止后可补交，重置后不再受理上一轮回执", async () => {
  const { session, calls } = simulate({ review: () => new Promise(() => {}) });
  const task = session.review(round());
  const { packet } = calls.review[0];
  session.cancel();
  await task;
  const raw = ballot(packet, "abc");
  assert.equal(session.submitManual("review", 0, raw, packet.token).ok, true);
  assert.equal(session.get().scores.validCount, 1);
  assert.equal(session.get().phase, "cancelled");
  session.reset();
  assert.equal(session.submitManual("review", 0, raw, packet.token).errorCode, "expired");
  assert.equal(calls.final.length, 0);
});

test("五站并行收票，取消时中止所有请求，迟到的进度与回执不能污染下一轮", async () => {
  const gate = Promise.withResolvers();
  let held = true;
  const { session, calls } = simulate({
    review: async (packet, id, job) => {
      if (held) {
        await gate.promise;
        job.progress("waiting");
        return ballot(packet, "abcde");
      }
      return ballot(packet, "cba");
    },
  });
  const previous = session.review(round("abcde"));
  const pending = calls.review.slice();
  assert.deepEqual(recipients(pending), ["a", "b", "c", "d", "e"]);
  session.cancel();
  assert.equal(session.get().phase, "cancelled");
  assert.ok(pending.every((job) => job.signal.aborted));
  assert.ok(session.get().jobs.every((job) => job.errorCode === "cancelled"));
  held = false;
  await session.review(round());
  const latest = session.get();
  assert.equal(latest.final.id, "c");
  gate.resolve();
  await previous;
  assert.equal(session.get(), latest);
  assert.equal(calls.review.length, 8);
  assert.deepEqual(recipients(calls.final), ["c"]);
});

test("整合中取消，迟到的有效答案也不能写入或触发递补", async () => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { session, calls } = simulate({
    review: (packet) => ballot(packet, "abc"),
    final: async (packet) => {
      started.resolve(true);
      await gate.promise;
      return synthesis(packet);
    },
  });
  const task = session.review(round());
  assert.equal(await Promise.race([started.promise, task.then(() => false)]), true);
  session.cancel();
  assert.ok(calls.final[0].signal.aborted);
  gate.resolve();
  await task;
  assert.equal(session.get().phase, "cancelled");
  assert.equal(session.get().attempts[0].errorCode, "cancelled");
  assert.equal(session.get().final, undefined);
  assert.deepEqual(recipients(calls.final), ["a"]);
});

test("整合回执截断或网页超时，按合格总分逐个递补，复用原会话并更新附件", async () => {
  const { session, calls } = simulate({
    review: fiveWayReview,
    final: (packet, id) => {
      if (id === "a") return synthesis(packet).split("\n").slice(0, -1).join("\n");
      if (id === "b") throw Object.assign(new Error("timeout"), { code: "timeout" });
      return synthesis(packet, "第三位候选完成整合");
    },
  });
  await session.review(round("abcde"));
  const { phase, attempts, final } = session.get();
  assert.equal(phase, "done");
  assert.deepEqual(recipients(calls.final), ["a", "b", "c"]);
  assert.deepEqual(
    attempts.map((item) => item.errorCode),
    ["end", "timeout", undefined],
  );
  assert.equal(new Set(attempts.map((item) => item.packet.token)).size, 3);
  assert.deepEqual(
    attempts.map((item) => item.instanceId),
    ["a", "b", "c"],
  );
  assert.equal(final.id, "c");
  assert.equal(final.text, "第三位候选完成整合");
});

test("全部整合失败后可手工提交对应回执，拒绝其他候选的回执和重复提交", async () => {
  const { session, calls } = simulate({ review: fiveWayReview, final: incomplete });
  await session.review(round("abcde"));
  const state = session.get();
  assert.equal(state.problem, "finalFailed");
  assert.equal(state.phase, "decision");
  assert.deepEqual(recipients(calls.final), ["a", "b", "c"]);
  const raw = synthesis(state.attempts[1].packet, "人工补交原回执");
  assert.equal(session.submitManual("final", 0, raw).errorCode, "token");
  assert.equal(session.get().final, undefined);
  assert.equal(session.submitManual("final", 1, raw).ok, true);
  assert.equal(session.get().phase, "done");
  assert.equal(session.get().attempts[1].manual, true);
  assert.equal(session.get().final.id, "b");
  assert.equal(session.get().final.text, "人工补交原回执");
  assert.equal(session.submitManual("final", 1, raw).ok, false);
  assert.equal(calls.final.length, 3);
});

test("整合失败后再补票会重算资格，旧材料对应的最终回执失效", async () => {
  const { session, calls } = simulate({ review: fiveWayReview, final: incomplete });
  await session.review(round("abcde"));
  const { attempts, jobs } = session.get();
  const previous = synthesis(attempts[0].packet);
  const replacement = ballot(jobs[4].packet, "edabc");
  assert.equal(session.submitManual("review", 4, replacement).ok, true);
  const updated = session.get();
  assert.equal(updated.scores.validCount, 4);
  assert.equal(updated.scores.winnerId, "e");
  assert.equal(updated.phase, "decision");
  assert.deepEqual(updated.attempts, []);
  assert.equal(session.submitManual("final", 0, previous).ok, false);
  assert.equal(session.get().final, undefined);
  assert.deepEqual(recipients(calls.final), ["a", "b", "c"]);
});

test(
  "五站并行上传，第一站未返回时其余四站也进入上传，取消会中止所有请求",
  { timeout: 3000 },
  async () => {
    const started = Promise.withResolvers();
    const sent = [];
    const input = round("abcde");
    const registry = new Map(
      input.candidates.map(({ id, appId }) => [
        id,
        {
          appId,
          getReviewStatus: async () => ({ busy: false, conversation: id }),
          send({ signal, files }) {
            sent.push(id);
            assert.equal(files.length, 1);
            assert.match(files[0].name, /^review-.*\.txt$/);
            if (sent.length === 5) started.resolve(signal);
            return new Promise((_, reject) =>
              signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
            );
          },
        },
      ]),
    );
    const delivery = createDelivery(registry, {
      get: () => ({ ready: true }),
      readySince: () => 0,
    });
    const completions = [];
    const session = createCouncil((task) => {
      const attempt = delivery(task);
      completions.push(attempt);
      return attempt;
    });
    const run = session.review(input);
    const first = await started.promise;
    session.cancel();
    await Promise.allSettled([run, ...completions]);
    assert.equal(first.aborted, true);
    assert.equal(completions.length, 5);
    assert.deepEqual(sent.sort(), ["a", "b", "c", "d", "e"]);
    assert.equal(session.get().phase, "cancelled");
  },
);
