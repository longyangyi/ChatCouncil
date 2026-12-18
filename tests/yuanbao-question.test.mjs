import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";
import { answerIssue, startRound, getRound, clearRound } from "../src/ui/council/round.js";

const profile = BUILTIN_CONFIG.chatApps.find((app) => app.id === "HunYuan").replyExtraction;
const question = "请结合附件比较两种方案。\n列出重要差异。";
const prompt =
  '<div class="hyc-content-text"><p>请结合附件比较两种方案。</p><p>列出重要差异。</p></div>';
const file = `<div class="styles_messageFile__cAddI"><div class="hyc-content-file">
  <span class="hyc-content-file__info__name">年终总结 12 月.pdf</span>
  <span class="hyc-content-file__info__size">1.25 MB</span>
</div></div>`;
const user = (body) => `<div class="agent-chat__list__item agent-chat__list__item--human">
  <div class="agent-chat__bubble agent-chat__bubble--human agent-chat__conv--human">
    <span class="agent-chat__bubble__prefix">用户</span>
    <div class="agent-chat__bubble__content">${body}</div>
    <span class="agent-chat__bubble__suffix">复制 编辑</span>
  </div>
</div>`;
const answer = (text) => `<div class="agent-chat__list__item--ai">
  <div class="agent-chat__bubble--ai"><div class="agent-chat__conv--ai__speech_show">
    <div class="hyc-common-markdown">${text}</div></div>
    <div class="agent-chat__conv--ai__toolbar">复制</div>
  </div>
</div>`;
const history = user("上次提问") + answer("上次回答");
const skip = !existsSync(chromium.executablePath()) && "未安装本地 Chromium";

async function delivered(baseline, appId = "HunYuan", hasAttachments = true) {
  const page = { appId, instanceId: "one", getReviewStatus: async () => baseline };
  const batch = startRound("local", question, [page], { hasAttachments });
  await Promise.resolve();
  batch.onResult({ instanceId: "one", result: { ok: true } });
  batch.finish();
  const round = getRound("local");
  return (status) => answerIssue(round, "one", status.reply, status);
}
test.afterEach(() => clearRound("local"));

test("元宝带附件的提问和回复只从同一轮读取", { skip }, async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      export {readReviewStatus} from "./src/content/review-status.js";
      export {extractLatestReply} from "./src/content/reply.js";
    `,
    },
    bundle: true,
    format: "iife",
    write: false,
    globalName: "reader",
  });
  const browser = await chromium.launch({
    channel: "chromium",
    headless: true,
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--no-proxy-server",
      "--disable-background-networking",
    ],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/*", (route) => route.abort());
  await page.addScriptTag({ content: outputFiles[0].text });
  async function read(body) {
    return page.evaluate(
      ({ body, profile }) => {
        document.body.innerHTML = "<main>" + body + "</main>";
        return window.reader.readReviewStatus(profile);
      },
      { body, profile },
    );
  }
  const verify = await delivered(await read(history));
  for (const body of [
    file + prompt + "<span>展开</span><span>复制</span>",
    prompt + file,
    '<div class="FileList_inputFileListSwiperItemReadonly__xyz"><span>计划.docx 21KB</span></div>' +
      prompt,
    '<div class="hyc-content-file">日志.txt 4KB</div>' +
      question +
      '<span class="hyc-content-md__expand">展开全文</span>',
    '<div class="hyc-content-text" style="overflow:hidden;max-height:1em">' +
      question +
      '<span class="copy-btn">复制</span></div>',
    '<div class="hyc-content-text" title="' +
      question +
      '">请结合附件比较…<button>展开</button></div>',
  ]) {
    const status = await read(history + user(body) + answer("本轮回答"));
    assert.equal(status.userText, question);
    assert.equal(verify(status), null);
  }
  assert.equal((await read(history + user(file))).reply, undefined);
  const missing = await page.evaluate(
    (config) => window.reader.extractLatestReply(config, new AbortController().signal),
    profile,
  );
  assert.equal(missing.error, "notFound");
  const noQuestion = await read(history + user(file) + answer("另一回复"));
  assert.equal(noQuestion.userText, undefined);
  assert.equal(verify(noQuestion), null);
  assert.equal(verify(await read(history + user(file) + answer("上次回答"))), "stale");
  assert.equal(
    verify(await read(history + user(file + prompt) + answer("REVIEW 010203040506"))),
    "receipt",
  );
  for (const other of [question + "另请列出费用", "请结合附件比较…", "其他问题"]) {
    const status = await read(
      history +
        user(file + '<div class="hyc-content-text">' + other + "</div>") +
        answer("又一条回复"),
    );
    assert.equal(verify(status), "differentQuestion");
  }
});

test("只允许元宝带附件时核对完整文件摘要，仍拒绝其它追问和跨对话回复", async () => {
  const before = { busy: false, reply: "旧回答", conversation: "chat/a" };
  const latest = { busy: false, reply: "新回答", conversation: "chat/a" };
  const verify = await delivered(before);
  const raw = { ...latest, userText: "计划.pdf\n1.5 MB\n" + question + "\n展开全文" };
  assert.equal(verify(raw), null);
  assert.equal(verify({ ...latest, userText: question + "\n表格.xlsx 100KB" }), null);
  assert.equal(verify({ ...raw, userText: raw.userText + "\n增加事例" }), "differentQuestion");
  assert.equal(
    verify({ ...latest, userText: question + "其他内容.docx 10 KB" }),
    "differentQuestion",
  );
  assert.equal(verify({ ...raw, conversation: "chat/b" }), "changedChat");
  assert.equal(verify({ ...raw, busy: true }), "busy");
  assert.equal(verify({ ...raw, reply: "旧回答" }), "stale");
  assert.equal((await delivered(before, "Gemini"))(raw), "differentQuestion");
  assert.equal((await delivered(before, "HunYuan", false))(raw), "differentQuestion");
  const pending = await delivered({ busy: false, userText: "尚未作答的旧问题" });
  assert.equal(pending(latest), "missingBaseline");
  assert.equal(pending({ ...latest, userText: question }), null);
});
