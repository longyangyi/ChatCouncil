import assert from "node:assert/strict";
import test from "node:test";
import { createDelivery, submissionState } from "../src/ui/council/transport.js";
import {
  getOriginals,
  getRound,
  clearRound,
  startRound,
  rememberAnswers,
  isCouncilReceipt,
} from "../src/ui/council/round.js";

test("返回编辑初答时读取本轮原答，切换轮次时释放，不能被旧任务写回", () => {
  const space = "originals";
  const first = startRound(space, "原问题", []);
  const round = getRound(space);
  const candidate = { id: "a", name: "豆包", appId: "DouBao", text: "保留这份原答。" };
  rememberAnswers(space, round, round.question, [candidate]);
  candidate.text = "改动后";
  assert.equal(getOriginals(space).answers.get("a").text, "保留这份原答。");
  assert.ok(isCouncilReceipt("REVIEW 12345678ABCD\nRANK F8 P3"));
  assert.ok(isCouncilReceipt("```text\nFINAL BA123456789A\n"));
  assert.ok(!isCouncilReceipt("我对这两种回答的评估"));
  first.finish();
  startRound(space, "下一题", []).finish();
  rememberAnswers(space, round, "迟到的材料", [candidate]);
  assert.equal(getOriginals(space), undefined);
  clearRound(space);
});

function fixture(override = {}) {
  const sent = [];
  const candidate = {
    id: "source-2",
    appId: "DeepSeek",
    conversation: "https://chat.deepseek.com/a/chat/s/42",
  };
  const status = {
    busy: false,
    reply: "第一轮推理",
    userText: "原问题",
    conversation: candidate.conversation,
    ...override,
  };
  const handle = {
    appId: candidate.appId,
    getReviewStatus: async () => status,
    send: async (payload) => {
      sent.push(payload);
      return {
        ok: false,
        attached: false,
        error: { type: "attachFailed", detail: "upload_missing" },
      };
    },
  };
  const registry = { get: (id) => (id === candidate.id ? handle : undefined) };
  const pageStatus = { get: () => ({ ready: true }), readySince: () => 0 };
  const job = {
    instanceId: candidate.id,
    candidate,
    kind: "review",
    packet: { prompt: "只评审本轮", content: "完整的 TXT", filename: "test.txt" },
    progress: () => {},
    signal: new AbortController().signal,
  };
  return { handle, registry, job, sent, deliver: createDelivery(registry, pageStatus) };
}

test("评审使用原始标签，保留已有消息，上传失败不改发纯文字且保留原因", async () => {
  const { job, sent, deliver } = fixture();
  await assert.rejects(deliver(job), { code: "upload_missing" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].conversation, job.candidate.conversation);
  assert.equal(sent[0].requireAttachment, true);
  assert.equal(new TextDecoder().decode(sent[0].files[0].buffer), "完整的 TXT");
});

test("切换对话、关闭标签、模型生成中均不会误投附件", async () => {
  for (const [change, error] of [
    [{ conversation: "elsewhere" }, "changedChat"],
    [{ busy: true }, "generating"],
  ]) {
    const { deliver, job, sent } = fixture(change);
    await assert.rejects(deliver(job), { code: error });
    assert.equal(sent.length, 0);
  }
  const { deliver, job, sent, registry } = fixture();
  registry.get = () => undefined;
  await assert.rejects(deliver(job), { code: "closedChat" });
  assert.equal(sent.length, 0);
});

test("清空输入框或显示旧投票都不能作为新消息送达凭据", () => {
  const packet = {
    token: "F01234567890",
    prompt: "只读取本轮附件",
    filename: "review-F01234567890.txt",
  };
  const before = { userText: "原问题", reply: "原回答" };
  assert.equal(submissionState({ ...before, composer: "empty" }, before, packet), "empty");
  assert.equal(submissionState({ ...before, composer: "pending" }, before, packet), "pending");
  assert.equal(
    submissionState({ reply: "REVIEW 012345678901", composer: "empty" }, before, packet),
    "empty",
  );
  assert.equal(submissionState({ reply: "REVIEW F01234567890" }, before, packet), "received");
  assert.equal(submissionState({ userText: packet.prompt }, before, packet), "received");
});

test("不同平台并行投递，丢失点击回调时仍只发送一次并校验回复", async () => {
  const editing = new Set();
  let overlap = 0;
  let sends = 0;
  const ids = ["a", "b"];
  const registry = new Map(
    ids.map((id) => [
      id,
      {
        appId: id,
        getReviewStatus: async () => ({ busy: false, reply: registry.get(id).reply }),
        async send(payload) {
          assert.equal(editing.has(id), false);
          editing.add(id);
          overlap = Math.max(overlap, editing.size);
          sends++;
          await new Promise((r) => setTimeout(r, 50));
          editing.delete(id);
          payload.onDispatch();
          registry.get(id).reply =
            "REVIEW AABBCCDDEEFF\nRANK X1 Y2\nCOMMENT X1 AA1111111111 完整\nCOMMENT Y2 BB2222222222 不足\nEND REVIEW AABBCCDDEEFF";
          if (id === "a") throw Error("页面丢失点击回调");
          return { ok: true, attached: true, status: "executed" };
        },
      },
    ]),
  );
  const deliver = createDelivery(registry, { get: () => ({ ready: true }), readySince: () => 0 });
  const results = await Promise.all(
    ids.map((id) =>
      deliver({
        candidate: { id, appId: id },
        instanceId: id,
        kind: "review",
        progress: () => {},
        signal: new AbortController().signal,
        packet: {
          filename: "review.txt",
          content: "本轮回答",
          prompt: "核实评审材料",
          token: "AABBCCDDEEFF",
          entries: [
            { id: "a", code: "X1", checksum: "AA1111111111" },
            { id: "b", code: "Y2", checksum: "BB2222222222" },
          ],
        },
      }),
    ),
  );
  assert.equal(sends, 2);
  assert.equal(overlap, 2);
  for (const result of results) assert.deepEqual(result.ranking, ids);
});

test("同一窗口的并发投递最多只有一份材料在填写", async () => {
  let writing = 0,
    max = 0,
    count = 0;
  const handle = {
    appId: "same",
    getReviewStatus: async () => ({ busy: false }),
    send: async () => {
      writing++;
      count++;
      max = Math.max(max, writing);
      await new Promise((resolve) => setTimeout(resolve, 20));
      writing--;
      return { ok: false, error: { type: "attachFailed", detail: "upload_rejected" } };
    },
  };
  const deliver = createDelivery(new Map([["same", handle]]), {
    get: () => ({ ready: true }),
    readySince: () => 0,
  });
  const run = () =>
    deliver({
      candidate: { id: "same", appId: "same" },
      instanceId: "same",
      kind: "review",
      progress: () => {},
      signal: new AbortController().signal,
      packet: { filename: "review.txt", content: "本轮材料", prompt: "请评审" },
    });
  const results = await Promise.allSettled([run(), run()]);
  assert.deepEqual(
    results.map((r) => r.reason?.code),
    ["upload_rejected", "upload_rejected"],
  );
  assert.equal(max, 1);
  assert.equal(count, 2);
});
