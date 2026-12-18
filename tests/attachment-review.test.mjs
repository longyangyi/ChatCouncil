import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { hasRequiredAttachments, serializeFiles } from "../src/shared/file-transfer.js";

test("评审附件必须已序列化、非空且整批有效", async () => {
  const file = new File(["回答正文"], "answers.txt", { type: "text/plain" });
  const [serialized] = await serializeFiles([file]);
  assert.equal(hasRequiredAttachments([serialized]), true);
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    [file],
    [serialized, {}],
    Array(1),
    [{ ...serialized, name: " " }],
    [{ ...serialized, buffer: new ArrayBuffer(0) }],
  ]) {
    assert.equal(hasRequiredAttachments(invalid), false);
  }
});

const browserOptions = { skip: !existsSync(chromium.executablePath()) && "未安装本地 Chromium" };
test("离线网页验证评审材料和回复读取", browserOptions, async (t) => {
  // 只在内存内编译内容脚本，模拟页面不访问外网，也不需要登录。
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { sendPrompt } from "./src/content/send-prompt.js";
        import { installFileReceiver } from "./src/content/file-receiver.js";
        import { readReviewStatus } from "./src/content/review-status.js";
        import { serializeFiles } from "./src/shared/file-transfer.js";
        installFileReceiver();
        window.testHub = { sendPrompt, readReviewStatus, serializeFiles };
      `,
      resolveDir: process.cwd(),
    },
    write: false,
    bundle: true,
    format: "iife",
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
  await t.test("只读轮询排除输入区、历史轮次和工具栏，支持生成状态与超长检查", async () => {
    const states = await page.evaluate(() => {
      document.body.innerHTML = `
        <main><p data-message-author-role="user">第一问</p>
          <div data-message-author-role="assistant">第一答</div>
          <p data-message-author-role="user">第二问</p></main>
        <aside><p data-message-author-role="assistant">导航记录</p></aside>
        <div contenteditable="true"><p data-role="assistant">编辑区</p></div>`;
      const { readReviewStatus } = window.testHub;
      const pending = readReviewStatus();
      const main = document.querySelector("main");
      main.insertAdjacentHTML(
        "beforeend",
        `<div data-message-author-role="assistant">
        <span data-role="reasoning">草稿</span><pre>ABC</pre><button>复制</button></div>
        <button data-testid="stop-button">停止生成</button>`,
      );
      let clicks = 0;
      document.querySelector("button").onclick = () => clicks++;
      const busy = readReviewStatus();
      document.querySelector("[data-testid=stop-button]").remove();
      const complete = readReviewStatus({ answerSelector: "[data-role=missing]" });
      document.querySelector("pre").textContent = "x".repeat(1000001);
      const tooLarge = readReviewStatus();
      return { pending, busy, complete, tooLarge, clicks, disabled: readReviewStatus(false) };
    });
    assert.deepEqual(states.pending, { busy: false, userText: "第二问" });
    assert.equal(states.busy.busy, true);
    assert.equal(states.complete.busy, false);
    assert.equal(states.complete.reply.trim(), "ABC");
    assert.equal(states.complete.userText, "第二问");
    assert.equal(states.clicks, 0);
    assert.equal(states.tooLarge.error, "tooLarge");
    assert.equal(states.tooLarge.reply, undefined);
    assert.equal(states.disabled.error, "unavailable");
  });

  await t.test("Markdown 代码栏、复制提示和换行不污染排名协议", async () => {
    const statuses = await page.evaluate(() => {
      document.body.innerHTML = '<div data-role="assistant"></div>';
      const answer = document.body.firstElementChild;
      const protocol = "REVIEW ABC\nRANK A2 B3\nEND REVIEW ABC";
      answer.textContent = protocol;
      const plain = window.testHub.readReviewStatus().reply;
      answer.innerHTML =
        '<div class="code-block-header">Text<button>复制</button></div>' +
        "<pre><span>纯文本</span><button>复制代码</button><code>" +
        protocol.replaceAll("\n", "<br>") +
        "</code></pre>";
      return [plain.trim(), window.testHub.readReviewStatus().reply.trim()];
    });
    assert.deepEqual(statuses, Array(2).fill("REVIEW ABC\nRANK A2 B3\nEND REVIEW ABC"));
  });

  await t.test("同一隐藏控件连续评审与总结，取消遗留的文件阻止普通广播", async () => {
    const results = await page.evaluate(async () => {
      document.body.innerHTML =
        '<form><textarea id="editor"></textarea><input type=file hidden accept=".txt"><button id="send" type=submit>发送</button></form>';
      const { sendPrompt, serializeFiles } = window.testHub;
      const form = document.querySelector("form");
      const input = form.querySelector("input");
      const editor = form.querySelector("textarea");
      let card;
      const sent = [];
      let controller;
      input.onchange = () => {
        card = document.createElement("div");
        card.dataset.attachment = "";
        card.dataset.status = "ready";
        card.textContent = input.files[0].name;
        form.append(card);
        if (card.textContent === "cancel.txt") setTimeout(() => controller.abort(), 20);
      };
      form.onsubmit = (event) => {
        event.preventDefault();
        sent.push(card?.textContent);
        card?.remove();
        editor.value = "";
      };
      const config = { id: "DeepSeek", inputSelector: "#editor", sendButtonSelector: "#send" };
      const outcomes = [];
      for (const filename of ["review.txt", "summary.txt", "cancel.txt", null]) {
        controller = new AbortController();
        const files = filename
          ? await serializeFiles([new File(["content"], filename, { type: "text/plain" })])
          : [];
        const result = await sendPrompt(
          config,
          { text: "发送指令", files, requireAttachment: !!filename },
          { isFirefox: false, signal: controller.signal, deadline: Date.now() + 3000 },
        );
        outcomes.push(result.ok || result.error.detail);
      }
      return { outcomes, sent, text: editor.value };
    });
    assert.deepEqual(results.sent, ["review.txt", "summary.txt"]);
    assert.equal(results.outcomes[3], "upload_duplicate");
    assert.equal(results.text, "");
  });
  const submit = (scenario, method = "paste", regular = false) =>
    page.evaluate(
      async ({ scenario, method, regular }) => {
        document.body.innerHTML = `<form>
      <textarea id="editor"></textarea><input id="file" type="file">
      <button id="send" type="submit">发送</button></form>`;
        const form = document.querySelector("form");
        const button = document.querySelector("#send");
        const editor = form.querySelector("textarea");
        const input = form.querySelector("input");
        const sent = [];
        const { sendPrompt, serializeFiles } = window.testHub;
        const file = new File(
          ["回答甲和乙"],
          scenario === "doubao" ? "review-A1B2C3D4E5F6.txt" : "answers.txt",
          { type: "text/plain" },
        );
        const files = await serializeFiles([file]);
        const card = document.createElement("div");
        card.setAttribute("data-attachment", "");
        card.dataset.status = "ready";
        card.textContent = file.name;
        const uploads = [];
        if (scenario === "old") form.append(card);
        if (scenario === "draft") editor.value = "保留我的草稿";
        if (scenario === "existing") {
          card.textContent = "previous.pdf";
          form.append(card);
        }
        if (scenario === "history")
          document.body.insertAdjacentHTML(
            "afterbegin",
            '<article data-testid="send_message"><div data-attachment data-status="ready">answers.txt</div></article>',
          );
        form.onsubmit = (event) => {
          event.preventDefault();
          sent.push([editor.value, card.isConnected && card.dataset.status]);
        };
        const upload = (received) => {
          if (received?.name !== file.name || scenario === "ignored" || scenario === "old") return;
          uploads.push(received.name);
          if (scenario === "text") {
            editor.value += "文本内容";
            return;
          }
          if (scenario === "doubao" || scenario === "deepseek") {
            card.removeAttribute("data-status");
            card.className = "file-card";
            card.innerHTML =
              scenario === "doubao"
                ? '<span>review-A1B2…E5F6.txt</span><button type="button" aria-label="删除附件">×</button>'
                : "<span>answers</span><span>.txt</span><div>TXT 2.5 KB</div>";
            form.append(card);
            return;
          }
          card.dataset.status = "uploading";
          if (scenario === "wrong") card.textContent = "different.txt";
          form.append(card);
          if (scenario === "reset-early") editor.value = "";
          if (scenario === "reset-late")
            setTimeout(() => {
              editor.value = "";
            }, 440);
          if (scenario === "failed") card.dataset.status = "failed";
          else if (scenario === "enable") {
            card.removeAttribute("data-status");
            button.disabled = true;
            setTimeout(() => {
              button.disabled = false;
            }, 350);
          } else if (scenario === "spinner") {
            card.removeAttribute("data-status");
            card.className = "file-card loading";
            setTimeout(() => {
              card.classList.remove("loading");
            }, 350);
          } else if (scenario === "removed") {
            card.dataset.status = "ready";
            button.disabled = true;
            setTimeout(() => {
              card.remove();
              button.disabled = false;
            }, 1200);
          } else if (scenario === "unknown") card.removeAttribute("data-status");
          else if (scenario !== "pending")
            setTimeout(() => {
              card.dataset.status = "ready";
            }, 120);
        };
        editor.onpaste = (event) => upload(event.clipboardData.files[0]);
        editor.ondrop = (event) => upload(event.dataTransfer.files[0]);
        input.onchange = () => upload(input.files[0]);
        if (scenario === "doubao") {
          input.remove();
          const trigger = document.createElement("button");
          trigger.type = "button";
          trigger.dataset.testid = "upload_file_button";
          form.append(trigger);
          trigger.onclick = () =>
            setTimeout(() => {
              input.dataset.testid = "upload-file-input";
              input.hidden = true;
              input.accept = ".txt";
              form.append(input);
              input.click();
            }, 900);
        }
        if (scenario === "deepseek") {
          input.hidden = true;
          button.classList.add("ds-button--primary");
          editor.onpaste = null;
        }
        if (scenario === "fallback") editor.onpaste = null;
        const config = {
          id: scenario === "doubao" ? "DouBao" : scenario === "deepseek" ? "DeepSeek" : "mock",
          inputSelector: "#editor",
          sendButtonSelector: "#send",
          fileInputSelector: scenario === "deepseek" || scenario === "doubao" ? undefined : "#file",
          attachMethod: ["deepseek", "doubao"].includes(scenario) ? undefined : method,
        };
        const result = await sendPrompt(
          config,
          {
            text: "进行评审",
            files: scenario === "invalid" ? [file] : scenario === "ordinary" ? [] : files,
            requireAttachment: !regular && scenario !== "ordinary",
          },
          {
            isFirefox: false,
            deadline:
              Date.now() +
              ([
                "ok",
                "reset-early",
                "reset-late",
                "removed",
                "enable",
                "spinner",
                "history",
                "deepseek",
                "doubao",
                "fallback",
              ].includes(scenario)
                ? 6500
                : 1050),
          },
        );
        return { result, sent, uploads, text: editor.value };
      },
      { scenario, method, regular },
    );

  for (const site of ["deepseek", "doubao"]) {
    await t.test("普通 TXT 附件也可通过文档控件上传 · " + site, async () => {
      const { result, sent, uploads } = await submit(site, "paste", true);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.report.attach.method, "input");
      assert.equal(sent.length, 1);
      assert.equal(uploads.length, 1);
    });
  }
  for (const scenario of ["doubao", "deepseek", "history", "fallback"]) {
    await t.test("当前会话中上传一次 · " + scenario, async () => {
      const { result, sent, uploads } = await submit(scenario);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(uploads.length, 1);
      assert.equal(sent.length, 1);
      if (scenario !== "history") assert.equal(result.report.attach.method, "input");
    });
  }
  for (const scenario of ["reset-early", "reset-late"]) {
    await t.test("挂载附件时编辑器被清空，只恢复一次文字，不重复提交 · " + scenario, async () => {
      const { result, sent, uploads } = await submit(scenario);
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(uploads.length, 1);
      assert.deepEqual(sent, [["进行评审", "ready"]]);
    });
  }
  for (const method of ["paste", "input", "drop"]) {
    await t.test(`${method} 等待本轮文件就绪再发送`, async () => {
      const { result, sent } = await submit("ok", method);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.report.attach.verified, true);
      assert.deepEqual(sent, [["进行评审", "ready"]]);
    });
  }
  for (const scenario of ["enable", "spinner"]) {
    await t.test(`有同名新附件且识别到上传结束 · ${scenario}`, async () => {
      const { result, sent } = await submit(scenario);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.report.attach.verified, true);
      assert.equal(sent.length, 1);
    });
  }
  for (const scenario of [
    "invalid",
    "existing",
    "text",
    "draft",
    "ignored",
    "old",
    "wrong",
    "pending",
    "unknown",
    "failed",
    "removed",
  ]) {
    await t.test(`无法确认附件时不单发文字 · ${scenario}`, async () => {
      const { result, sent, text } = await submit(scenario);
      assert.equal(
        text,
        scenario === "draft" ? "保留我的草稿" : scenario === "text" ? "进行评审文本内容" : "",
      );
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.attached, false);
      assert.equal(result.error.type, "attachFailed");
      assert.deepEqual(sent, []);
    });
  }
  await t.test("普通纯文字发送不受影响", async () => {
    const { result, sent } = await submit("ordinary");
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(sent, [["进行评审", false]]);
  });
});
