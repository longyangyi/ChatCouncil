import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";
import { makeReview, parseReview } from "../src/ui/council/protocol.js";

const skip = !existsSync(chromium.executablePath()) && "未安装本地 Chromium";
test("离线 DOM 样本：识别平台问答和代码块回执", { skip }, async (t) => {
  const { outputFiles } = await build({
    entryPoints: ["src/content/review-status.js"],
    write: false,
    bundle: true,
    format: "iife",
    globalName: "testStatus",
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
  const read = (appId, html) =>
    page.evaluate(
      ({ html, profile }) => {
        document.body.innerHTML = html;
        return window.testStatus.readReviewStatus(profile);
      },
      { html, profile: BUILTIN_CONFIG.chatApps.find((app) => app.id === appId)?.replyExtraction },
    );

  await t.test("清言合并同一轮多段正文，排除思考、文件预览和旧轮次", async () => {
    const status = await read("ChatGLM", `
      <main><div><div class="markdown-body">旧输出</div><div class="message-toolbar--assistant">复制</div></div>
      <div class="message-row--user">新问题</div>
      <div><div class="thinking-content">思考</div><div class="code-preview">预览</div>
      <div class="markdown-body">第一段正文</div><div class="markdown-body">第二段正文</div>
      <div class="message-toolbar--assistant">复制</div></div></main>`);
    assert.match(status.reply, /第一段正文[\s\S]*第二段正文/);
    assert.doesNotMatch(status.reply, /思考|旧输出|预览|复制/);
  });

  await t.test("DeepSeek 的虚拟列表不把旧答案错配给新问题", async () => {
    const before = `
      <main>
        <div data-virtual-list-item-key="1"><div class="ds-user-message">第一问</div></div>
        <div data-virtual-list-item-key="2"><div class="ds-assistant-message-main-content">旧回答</div></div>
        <div data-virtual-list-item-key="3"><div class="ds-user-message-main-content">
          <span class="ds-file-card">上传材料.txt</span>本轮提问<button>复制</button>
        </div></div>
      </main>`;
    assert.deepEqual(await read("DeepSeek", before), { busy: false, userText: "本轮提问" });
    const current = before + `<div class="ds-assistant-message-main-content">新回答</div>`;
    assert.deepEqual(await read("DeepSeek", current), {
      busy: false,
      userText: "本轮提问",
      reply: "新回答",
    });
  });

  await t.test("豆包排除附件、输入区域和操作栏，只保留实际提问和回复", async () => {
    const status = await read(
      "DouBao",
      `
      <div data-testid="send_message"><div data-testid="file_card">旧文件</div>
        <div data-testid="message_text_content">实际提问</div>
        <div data-testid="message_action_bar">重试</div>
      </div>
      <div data-testid="receive_message">实际回答<div role="toolbar">复制</div></div>
      <div class="guidance-input-content"><div data-testid="send_message">输入草稿</div></div>`,
    );
    assert.deepEqual(status, { busy: false, userText: "实际提问", reply: "实际回答" });
  });

  await t.test("千问没有提问气泡的最新回答，不沿用历史问题或编辑器草稿", async () => {
    const before = `<div class="chat-questions-card-wrap"><span data-file-id="f">附件</span>早先问题</div>
      <div class="chat-answers-card-wrap">早先回答<div data-answer-feedback-toolbar>投票</div></div>`;
    assert.deepEqual(await read("Qwen", before), {
      busy: false,
      userText: "早先问题",
      reply: "早先回答",
    });
    const latest =
      before +
      `<div class="chat-answers-card-wrap">本次回答</div>
      <div data-chat-input-shell><div class="chat-question">草稿</div></div>`;
    assert.deepEqual(await read("Qwen", latest), { busy: false, reply: "本次回答" });
  });

  await t.test("评审只复原当前气泡中的行边界，不回溯上一票或合并不同回执", async () => {
    const input = {
      question: "提问",
      candidates: [
        { id: "a", text: "甲" },
        { id: "b", text: "乙" },
      ],
    };
    const old = makeReview(input);
    const current = makeReview(input);
    const receipt = (packet) => [
      "REVIEW " + packet.token,
      "RANK " + packet.entries.map((entry) => entry.code).join(" "),
      ...packet.entries.map(
        (entry) => "COMMENT " + entry.code + " " + entry.checksum + " 论点清楚",
      ),
      "END REVIEW " + packet.token,
    ];
    const history = `<div class="chat-answers-card-wrap"><pre>${receipt(old).join("\n")}</pre></div>`;
    const request = history + '<div class="chat-question-card-wrap">请继续评审</div>';
    assert.equal((await read("Qwen", request)).reply, undefined);
    const code = receipt(current)
      .map(
        (line, i) =>
          `<span class="line"><span class="react-syntax-highlighter-line-number">${i}</span>${line}</span>`,
      )
      .join("");
    const html =
      request +
      `<div class="chat-answers-card-wrap">
       <div class="code-block-toolbar">纯文本<button>复制</button></div>
       <pre><code>${code}</code></pre></div>`;
    const { reply } = await read("Qwen", html);
    assert.deepEqual(reply.trim().split("\n"), receipt(current));
    assert.equal(parseReview(reply, current).ok, true);
    assert.equal(parseReview(reply, old).ok, false);
    const stale = await read("Qwen", history);
    assert.equal(parseReview(stale.reply, current).ok, false);
    const two = await read(
      "Qwen",
      request +
        `<div class="chat-answers-card-wrap">
      <pre>${receipt(old).join("\n")}</pre><pre><code>${code}</code></pre></div>`,
    );
    assert.equal(parseReview(two.reply, current).ok, false);
    const wrapped = await read(
      "DouBao",
      `<div data-testid="receive_message">
      <div class="code-toolbar">
        <pre><code>${receipt(current)
          .map((line) => `<span style="display:block">${line}</span>`)
          .join("")}</code></pre>
        <div class="toolbar">纯文本 复制代码</div>
      </div></div>`,
    );
    assert.equal(parseReview(wrapped.reply, current).ok, true);
  });

  await t.test("五站按当前回答提取，排除工具栏、思考区和无关的停止控件", async () => {
    const samples = {
      ChatGPT:
        '<article><div data-content-search-unit-key="a:user">原题</div></article><article><div data-content-search-unit-key="b:assistant"><div class="markdown">初答</div></div></article>',
      Gemini:
        "<user-query>原题</user-query><model-response><model-thoughts>中间思考</model-thoughts><p>初答</p></model-response>",
      HunYuan:
        '<div class="agent-chat__bubble--human">原题</div><div class="agent-chat__list__item--ai"><div class="agent-chat__bubble--ai"><div class="agent-chat__conv--ai__speech_show"><div class="hyc-common-markdown">初答</div></div></div></div>',
      ChatGLM:
        '<div class="message-row--user">原题</div><div><div class="thinking-content"><p class="markdown-body">中间思考</p></div><div class="markdown-body">初答</div><div class="message-toolbar--assistant">复制</div></div>',
      DeepSeek:
        '<div class="ds-user-message">原题</div><div class="ds-assistant-message-main-content">初答</div>',
    };
    const stale =
      '<div data-role="assistant" data-streaming="true">旧回答<button data-testid="stop-button">停止生成</button></div>';
    const irrelevant =
      '<button class="stop-button" aria-label="停止朗读">停止</button><button title="Stop audio">Stop</button><button hidden data-testid="stop-button">停止生成</button>';
    for (const [site, html] of Object.entries(samples)) {
      const status = await read(site, stale + html + irrelevant);
      assert.deepEqual(status, { busy: false, userText: "原题", reply: "初答" }, site);
      assert.equal(
        (await read(site, html + '<button aria-label="停止生成 (Esc)"></button>')).busy,
        true,
        site,
      );
    }
  });
  await t.test("只读检测临时占位、流式和智谱工具栏，排除输入区及独立预览", async () => {
    assert.equal(
      (
        await read(
          "ChatGPT",
          '<article data-talvt-turn-state="streaming"><div data-message-author-role="assistant">半句</div></article>',
        )
      ).busy,
      true,
    );
    assert.equal((await read("Gemini", "<model-response>思考中…</model-response>")).busy, true);
    assert.equal(
      (
        await read(
          "HunYuan",
          '<div class="agent-chat__bubble--ai">开始</div><div id="yuanbao-stop-btn">停止生成</div>',
        )
      ).busy,
      true,
    );
    assert.equal(
      (await read("ChatGLM", '<div class="message--assistant" aria-busy="true">半句</div>')).busy,
      true,
    );
    assert.equal(
      (
        await read(
          "ChatGLM",
          '<main><div class="markdown-body">文件预览</div><div class="chat-sender"><div class="message--assistant">草稿</div></div></main>',
        )
      ).reply,
      undefined,
    );
  });
});
