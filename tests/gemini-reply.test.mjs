import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";
import { makeReview, makeFinal, parseReview, parseFinal } from "../src/ui/council/protocol.js";
import { startRound, getRound, answerIssue, clearRound } from "../src/ui/council/round.js";

// 本地构造 Angular 组件和多轮问答，不访问站点、账号或剪贴板。
const profile = BUILTIN_CONFIG.chatApps.find((app) => app.id === "Gemini").replyExtraction;
const question = "怎样保护文件？\n请列出两点。";
const query = (text) => `<user-query><user-query-content>
  <div class="file-preview-container">项目计划.txt</div>
  <div class="query-content"><div class="query-text">
    <h5 class="cdk-visually-hidden screen-reader-user-query-label">你说过 ${text}</h5>
    ${text
      .split("\n")
      .map((line) => `<p class="query-text-line" dir="ltr">${line}</p>`)
      .join("")}
  </div></div>
  <prompt-copy-button>复制</prompt-copy-button><prompt-edit-button>编辑</prompt-edit-button>
</user-query-content></user-query>`;
const thoughts = `<thinking-overlay><div class="thoughts-content">
  <message-content><div class="markdown">中间推导，不属于答案。</div></message-content>
</div></thinking-overlay>`;
const answer = (body) => `<model-response style="display:contents"><response-container>
  <div class="response-container"><div hidden><message-content>已放弃草稿</message-content></div>
    <div class="presented-response-container"><div class="response-container-content">
      <div class="response-content">${thoughts}
        <div class="model-response-label-announcer"><h6 class="cdk-visually-hidden">Gemini 说</h6></div>
        <model-response-content><structured-content-container class="model-response-text">
          <message-content><div class="markdown markdown-main-panel">${body}</div></message-content>
        </structured-content-container></model-response-content>
        <div class="response-footer"><sources-list>来源</sources-list></div>
      </div>
    </div></div>
  </div>
</response-container><message-actions>再生成</message-actions></model-response>`;
const turn = (q, body) => `<div class="conversation-container">${query(q)}${body}</div>`;
const previous = turn("前一个问题", answer("<p>上次的答复</p>"));
const codeBlock = (lines) => `<code-block>
  <div class="code-block-decoration">纯文本<button>复制代码</button></div>
  <pre><code data-test-id="code-content">${lines.map((line) => `<span class="hljs-line">${line}</span>`).join("")}</code></pre>
</code-block>`;
const skip = !existsSync(chromium.executablePath()) && "未安装本地 Chromium";
test("Gemini 对话轮次、初答和评审协议", { skip }, async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      export {readReviewStatus} from "./src/content/review-status.js";
      export {extractLatestReply} from "./src/content/reply.js";
    `,
    },
    bundle: true,
    write: false,
    format: "iife",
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
  const load = (html) =>
    page.evaluate((html) => {
      document.body.innerHTML =
        '<aside><user-query>不相关页面</user-query></aside><main><infinite-scroller class="chat-history">' +
        html +
        "</infinite-scroller><rich-textarea><div contenteditable=true>尚未提交的草稿</div></rich-textarea></main>";
    }, html);
  const read = () => page.evaluate((config) => window.reader.readReviewStatus(config), profile);
  const extract = () =>
    page.evaluate(
      (config) => window.reader.extractLatestReply(config, new AbortController().signal),
      profile,
    );

  await t.test("正确核对多行原题，排除附件、读屏文字、思考和旧草稿", async () => {
    await load(previous);
    const baseline = await read();
    const job = startRound("sample", question, [
      { instanceId: "gemini", getReviewStatus: async () => baseline },
    ]);
    t.after(() => clearRound("sample"));
    await Promise.resolve();
    job.onResult({ instanceId: "gemini", result: { ok: true } });
    job.finish();
    await load(previous + turn(question, answer("<p>一、设置权限。</p><p>二、定期备份。</p>")));
    const status = await read();
    assert.deepEqual(status, {
      busy: false,
      userText: question,
      reply: "一、设置权限。\n二、定期备份。",
    });
    assert.equal(answerIssue(getRound("sample"), "gemini", status.reply, status), null);
    assert.equal((await extract()).text, status.reply);
    await load(previous + turn(question, answer("<p>上次的答复</p>")));
    const repeated = await read();
    assert.equal(answerIssue(getRound("sample"), "gemini", repeated.reply, repeated), "stale");
    await load(previous + turn("另一条问题", answer("<p>另一条答复</p>")));
    const unrelated = await read();
    assert.equal(
      answerIssue(getRound("sample"), "gemini", unrelated.reply, unrelated),
      "differentQuestion",
    );
  });

  await t.test("仅提供内层组件时仍配对本轮，不从思考面板及输入区选取答案", async () => {
    await load(
      previous +
        `<div class="conversation-container">
      <div class="query-text"><p class="query-text-line">新问题</p></div>
      <model-response-content><message-content id="message-content-id-r_123">
        <div class="markdown-main-panel">新回答</div>
      </message-content></model-response-content>
      ${thoughts}<div contenteditable="true"><message-content>草稿</message-content></div>
    </div>`,
    );
    assert.deepEqual(await read(), { busy: false, userText: "新问题", reply: "新回答" });
    assert.equal((await extract()).text, "新回答");
  });

  await t.test("新问题尚无回答或仅在思考，轮询和补读均不得退回上一轮", async () => {
    await load(previous + turn(question, ""));
    assert.deepEqual(await read(), { busy: false, userText: question });
    assert.equal((await extract()).error, "notFound");
    await load(previous + turn(question, `<model-response>${thoughts}</model-response>`));
    assert.deepEqual(await read(), { busy: true, userText: question });
    assert.equal((await extract()).ok, false);
    await load(
      previous +
        turn(question, answer("<p>部分正文</p>")) +
        '<button data-test-id="stop-generating-button">停止生成</button>',
    );
    assert.equal((await read()).busy, true);
  });

  await t.test("只读取展示中的草稿，保留多段回答和代码", async () => {
    await load(
      previous +
        turn(
          question,
          `<model-response>
      <div class="response-content"><message-content>草稿</message-content></div>
      <div class="presented-response-container"><div class="response-content">
        <message-content><div class="markdown">第一段</div></message-content>
        <code-block><div class="code-block-decoration">代码</div><pre><code>A = 1<br>B = 2</code></pre></code-block>
        <message-content><div class="markdown">最后一段</div></message-content>
      </div></div></model-response>`,
        ),
    );
    assert.equal((await read()).reply, "第一段\nA = 1\nB = 2\n最后一段");
    await load(
      turn(
        question,
        '<model-response><div class="presented-response-container">甲</div><div class="presented-response-container">乙</div></model-response>',
      ),
    );
    assert.equal((await read()).error, "ambiguous");
    assert.equal((await extract()).error, "ambiguous");
  });

  await t.test("代码块回执逐行保留，拒绝过期票，最终答案不带语言标签和按钮", async () => {
    const candidates = [
      { id: "g", text: "甲" },
      { id: "d", text: "乙" },
    ];
    const old = makeReview({ question, candidates });
    const packet = makeReview({ question, candidates });
    const receipt = ({ token, entries }) => [
      "REVIEW " + token,
      "RANK " + entries.map((entry) => entry.code).join(" "),
      ...entries.map(({ code, checksum }) => `COMMENT ${code} ${checksum} 观点清楚，需更多论据。`),
      "END REVIEW " + token,
    ];
    const rows = receipt(packet);
    const history =
      turn("上轮点评", answer(codeBlock(receipt(old)))) + turn("新点评", answer(codeBlock(rows)));
    await load(history);
    const status = await read();
    assert.equal(status.reply, rows.join("\n"));
    const valid = parseReview(status.reply, packet);
    assert.ok(valid.ok);
    assert.equal(parseReview(status.reply, old).ok, false);
    assert.equal((await extract()).text.trim(), rows.join("\n"));
    const votes = candidates.map(({ id }) => ({ ...valid, voterId: id }));
    const final = makeFinal({ question, candidates, votes });
    const lines = [
      "FINAL " + final.token,
      "COVER " + final.entries.map(({ code, checksum }) => code + ":" + checksum).join(" "),
      "第一行整合内容",
      "第二行整合内容",
      "END FINAL " + final.token,
    ];
    await load(history + turn("整合", answer(codeBlock(lines))));
    assert.deepEqual(parseFinal((await read()).reply, final), {
      ok: true,
      text: "第一行整合内容\n第二行整合内容",
    });
    await load(history + turn("新一轮", answer(codeBlock(rows) + codeBlock(lines))));
    assert.equal(parseFinal((await read()).reply, final).ok, false);
    assert.equal(parseReview((await read()).reply, packet).ok, false);
  });
});
