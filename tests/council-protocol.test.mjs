import test from "node:test";
import assert from "node:assert/strict";
import {
  makeReview,
  parseReview,
  makeFinal,
  parseFinal,
  tally,
} from "../src/ui/council/protocol.js";
import { MAX_REPLY_LENGTH } from "../src/shared/reply-validation.js";

const question = "测试题\n请分别解释 ∀ 和 ∃。";
function candidatesFor(ids = "abc") {
  return Array.from(ids, (id, index) => ({
    id,
    appId: "private-app-id",
    name: "private-platform-name",
    text: `原始回答第 ${index + 1} 份。\r\n  A * B，保留空格、代码和换行。  \n`,
  }));
}

function receipt(packet) {
  const { token, entries } = packet;
  return [
    `REVIEW ${token}`,
    "RANK " +
      entries
        .map(({ code }) => code)
        .reverse()
        .join(" "),
    ...entries.map(
      ({ code, checksum }, index) =>
        `COMMENT ${code} ${checksum} 观点 ${index + 1}，推导 2*3=6 清晰，缺少反例。`,
    ),
    `END REVIEW ${token}`,
  ];
}

function vote(voterId, order) {
  return {
    voterId,
    ok: true,
    ranking: [...order],
    comments: Object.fromEntries([...order].map((id) => [id, `意见-${voterId}-${id}`])),
  };
}

function completeFinal(packet, body) {
  const checks = packet.entries.map(({ code, checksum }) => `${code}:${checksum}`);
  return [
    `FINAL ${packet.token}`,
    "COVER " + checks.join(" "),
    body,
    `END FINAL ${packet.token}`,
  ].join("\n\n");
}

test("八位评审完整轮转，匿名编号独立，校验值只跟随正文，原文不截断", () => {
  const candidates = candidatesFor("abcdefgh");
  candidates[1].text = "内容".repeat(30000) + "完";
  const snapshot = structuredClone(candidates);
  const positions = Array.from(candidates, () => new Set());
  const assignedCodes = new Set();
  for (const orderIndex of candidates.keys()) {
    const packet = makeReview({ question, candidates, orderIndex });
    assert.match(packet.filename, /^review-[A-F0-9]{12}\.txt$/);
    assert.ok(packet.content.startsWith("COUNCIL REVIEW " + packet.token + "\n"));
    assert.ok(packet.content.includes(question));
    assert.ok(!packet.content.includes("private-"));
    assert.ok(!packet.prompt.includes(question) && !packet.prompt.includes(packet.token));
    assert.equal(packet.entries.length, candidates.length);
    packet.entries.forEach(({ id, code, checksum }, position) => {
      positions[position].add(id);
      assert.match(code, /^[A-Z]\d$/);
      assert.ok(!assignedCodes.has(code));
      assignedCodes.add(code);
      const { text } = candidates.find((candidate) => candidate.id === id);
      assert.ok(packet.content.includes(`ANSWER ${code}\n${text}\nCHECK ${code} ${checksum}`));
      assert.equal(packet.content.split(checksum).length, 2);
      assert.ok(!packet.prompt.includes(checksum));
    });
  }
  assert.deepEqual(candidates, snapshot);
  assert.ok(positions.every((ids) => ids.size === candidates.length));
});

test("按本票匿名编号还原排名与点评，保留公式，允许 Markdown、中文标点和 CRLF", () => {
  const packet = makeReview({ question, candidates: candidatesFor() });
  const lines = receipt(packet);
  const expected = {
    ok: true,
    ranking: packet.entries.map(({ id }) => id).reverse(),
    comments: Object.fromEntries(
      packet.entries.map(({ id }, index) => [id, `观点 ${index + 1}，推导 2*3=6 清晰，缺少反例。`]),
    ),
  };
  assert.deepEqual(parseReview(lines.join("\n"), packet), expected);
  const marked = lines.map((line) => {
    if (line.startsWith("RANK ")) return "**RANK**：" + line.slice(5).split(" ").join(" > ");
    if (line.startsWith("COMMENT "))
      return (
        "- " + line.split(" ").slice(0, 3).join("，") + "：" + line.split(" ").slice(3).join(" ")
      );
    return "**" + line + "**";
  });
  assert.deepEqual(
    parseReview(["\x60\x60\x60text", ...marked, "\x60\x60\x60"].join("\r\n"), packet),
    expected,
  );
});

test("缺少排名、重复编号或点评、错误校验、错轮及未读完整均整票拒绝", () => {
  const input = { question, candidates: candidatesFor() };
  const packet = makeReview(input);
  const [head, rank, first, second, third, end] = receipt(packet);
  const [a, b] = packet.entries;
  const invalid = [
    ["rank", [head, first, second, third, end]],
    ["rank", [head, `RANK ${a.code} ${b.code}`, first, second, third, end]],
    ["duplicate", [head, rank, rank, first, second, third, end]],
    ["duplicate", [head, rank.replace(a.code, b.code), first, second, third, end]],
    ["duplicate", [head, rank, first, first, third, end]],
    ["unknown", [head, rank.replace(a.code, "X0"), first, second, third, end]],
    ["check", [head, rank, first.replace(a.checksum, b.checksum), second, third, end]],
    ["comment", [head, rank, first, second, end]],
    ["comment", [head, rank, `COMMENT ${a.code} ${a.checksum}`, second, third, end]],
    ["incomplete", [`INCOMPLETE ${packet.token}`]],
    ["token", receipt(makeReview(input))],
    ["end", [head, rank, first, second, third]],
    ["empty", ["  "]],
  ];
  for (const [reason, lines] of invalid) {
    const result = parseReview(lines.join("\n"), packet);
    assert.equal(result.ok, false, reason);
    assert.equal(result.errorCode, reason);
    assert.ok(result.error);
    assert.ok(!result.ranking && !result.comments);
  }
});

test("主榜 N 到 1 计分，副榜删除自评后重排，重复投票不增加票数", () => {
  const a = vote("a", "abc");
  const votes = [a, a, vote("b", "abc"), vote("c", "abc"), vote("x", "cba")];
  const scores = tally(candidatesFor(), votes);
  assert.equal(scores.validCount, 3);
  assert.equal(scores.required, 2);
  assert.equal(scores.winnerId, "a");
  assert.equal(scores.disputed, false);
  assert.deepEqual(scores.rows, [
    { id: "a", score: 9, peerAverage: 2, eligible: true },
    { id: "b", score: 6, peerAverage: 1.5, eligible: true },
    { id: "c", score: 3, peerAverage: 1, eligible: true },
  ]);
});

test("失格者保留排名但不能整合，优先选择两榜一致的合格最高分", () => {
  const scores = tally(candidatesFor(), [
    vote("a", "bca"),
    vote("b", "cab"),
    { ...vote("c", "cab"), ok: false },
  ]);
  assert.equal(scores.validCount, 2);
  assert.equal(scores.winnerId, "b");
  assert.deepEqual(scores.rows[0], { id: "c", score: 5, peerAverage: 1.5, eligible: false });
});

test("主副榜不一致时总分优先，主榜同分再比较他评均分", () => {
  const common = [vote("a", "abc"), vote("b", "abc")];
  const conflict = tally(candidatesFor(), [...common, vote("c", "bac")]);
  assert.deepEqual(conflict.mainLeaders, ["a"]);
  assert.deepEqual(conflict.peerLeaders, ["b"]);
  assert.equal(conflict.disputed, true);
  assert.equal(conflict.winnerId, "a");
  const tied = tally(candidatesFor(), [...common, vote("c", "bca")]);
  assert.deepEqual(
    tied.rows.map((row) => [row.id, row.score, row.peerAverage]),
    [
      ["b", 7, 2],
      ["a", 7, 1.5],
      ["c", 4, 1],
    ],
  );
  assert.equal(tied.leaderId, "b");
  assert.equal(tied.winnerId, "b");
});

test("两榜完全同分按窗口顺序决胜，投票到达顺序无关", () => {
  const ballots = [vote("a", "abc"), vote("b", "bca"), vote("c", "cab")];
  for (const ids of ["cab", "abc", "bac"]) {
    const candidates = candidatesFor(ids);
    const scores = tally(candidates, ballots);
    assert.ok(scores.rows.every((row) => row.score === 6 && row.peerAverage === 1.5));
    assert.deepEqual(
      scores.rows.map((row) => row.id),
      [...ids],
    );
    assert.equal(scores.winnerId, ids[0]);
    assert.deepEqual(tally(candidates, ballots.toReversed()), scores);
  }
  const pair = tally(candidatesFor("ba"), [vote("a", "ab"), vote("b", "ba")]);
  assert.equal(pair.winnerId, "b");
  assert.ok(pair.rows.every((row) => row.peerAverage === 1));
});

test("所有窗口数采用两张有效票门槛，仅一票时只提供手动确认的合格人选", () => {
  for (const ids of ["ab", "abc", "abcd", "abcde"]) {
    const candidates = candidatesFor(ids);
    const empty = tally(candidates, []);
    assert.equal(empty.leaderId, null);
    assert.equal(empty.winnerId, null);
    const first = vote("b", ids);
    const single = tally(candidates, [first, first, { ...vote("a", ids), ok: false }]);
    assert.equal(single.required, 2);
    assert.equal(single.validCount, 1);
    assert.equal(single.winnerId, null);
    assert.equal(single.leaderId, "b");
    assert.equal(single.rows.find((row) => row.id === "b").peerAverage, null);
    const two = tally(candidates, [first, vote("a", ids)]);
    assert.equal(two.validCount, 2);
    assert.equal(two.winnerId, "a");
  }
});

test("整合材料按新编号对齐原答、总分、他评均分和有效点评，跳过废票", () => {
  const candidates = candidatesFor();
  const votes = [vote("a", "bca"), vote("b", "cab"), { ...vote("c", "cab"), ok: false }];
  const scores = tally(candidates, votes);
  const packet = makeFinal({
    question,
    candidates,
    votes,
    tally: scores,
    instructions: "写明依据。",
    language: "ja",
  });
  assert.match(packet.filename, /^final-[A-F0-9]{12}\.txt$/);
  for (const text of [question, "写明依据。", "日本語"]) assert.ok(packet.content.includes(text));
  assert.ok(!packet.prompt.includes(packet.token));
  assert.ok(!packet.content.includes("意见-c-") && !packet.content.includes("private-"));
  for (const { id, code, checksum } of packet.entries) {
    const row = scores.rows.find((item) => item.id === id);
    assert.ok(packet.content.includes(`SCORE ${code} ${row.score} ${row.peerAverage}`));
    assert.ok(packet.content.includes(candidates.find((item) => item.id === id).text));
    assert.ok(!packet.prompt.includes(checksum));
    for (const voter of ["a", "b"])
      assert.ok(packet.content.includes(`COMMENT ${code} 意见-${voter}-${id}`));
  }
});

test("整合回执须有本次首尾标识、全部校验和正文，保留 Markdown 正文", () => {
  const candidates = candidatesFor();
  const votes = [vote("a", "abc"), vote("b", "abc"), vote("c", "abc")];
  const packet = makeFinal({ question, candidates, votes, language: "en" });
  const text = "## Final answer\n\n**重点**\n\n  - 公式 2 * 3 = 6";
  const raw = completeFinal(packet, text);
  assert.deepEqual(parseFinal(raw, packet), { ok: true, text });
  const [a, b] = packet.entries;
  assert.equal(parseFinal(raw.replace(a.checksum, b.checksum), packet).errorCode, "check");
  assert.equal(
    parseFinal(raw.replace(`${a.code}:${a.checksum}`, ""), packet).errorCode,
    "coverage",
  );
  assert.equal(
    parseFinal(raw.replace(`${a.code}:${a.checksum}`, `${b.code}:${b.checksum}`), packet).errorCode,
    "coverage",
  );
  assert.equal(parseFinal(raw.replace(text, ""), packet).errorCode, "noFinal");
  assert.equal(parseFinal(raw.slice(0, -1), packet).errorCode, "end");
  assert.equal(parseFinal(raw + raw, packet).ok, false);
  assert.equal(parseFinal(`INCOMPLETE ${packet.token}`, packet).errorCode, "incomplete");
});

test("超长单条内容拒绝处理，不会截短后继续计票", () => {
  const candidates = candidatesFor();
  const packet = makeReview({ question, candidates, language: "en" });
  const oversized = "x".repeat(MAX_REPLY_LENGTH + 1);
  assert.equal(parseReview(oversized, packet).errorCode, "tooLong");
  assert.equal(parseFinal(oversized, packet).errorCode, "tooLong");
  candidates[0].text = oversized;
  assert.throws(() => makeReview({ question, candidates, language: "en" }), /limit/);
  assert.throws(() => makeReview({ question: "", candidates }), /原问题/);
});
