import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const options = { skip: !existsSync(chromium.executablePath()) && "未安装本地 Chromium" };
test("评审上传到当前页面，仅通知并提交一次", options, async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import {sendPrompt} from "./src/content/send-prompt.js";
      import {installFileReceiver} from "./src/content/file-receiver.js";
      import {serializeFiles} from "./src/shared/file-transfer.js";
      installFileReceiver();
      window.hub={sendPrompt,serializeFiles};
    `,
    },
    bundle: true,
    format: "iife",
    write: false,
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
  const run = (site, scenario) =>
    page.evaluate(
      async ({ site, scenario }) => {
        const qwen = site === "Qwen";
        const uploadId = "upload-menu";
        const slate =
          '<div role="textbox" data-slate-editor="true" contenteditable="true" style="height:36px"><p data-slate-node="element"><span data-slate-leaf="true"><span data-slate-zero-width="n">\ufeff<br></span><span data-slate-placeholder contenteditable=false>向千问提问</span></span></p></div>';
        document.body.innerHTML = `<main data-message-author-role="assistant">历史回答</main>
      <form ${qwen ? "data-chat-input-shell" : ""}>
        ${qwen ? slate : "<textarea></textarea>"}
        <button type=button class="ds-button--primary" id="clear">清空对话</button>
        <button type=button id="${uploadId}" aria-label="添加附件" aria-haspopup="menu"></button>
        ${scenario === "keyboard" ? "" : '<button type=button id="send" aria-label="发送消息" disabled></button>'}
      </form>`;
        const form = document.querySelector("form");
        const editor = form.querySelector("[contenteditable=true],textarea");
        const submit = form.querySelector("#send");
        const events = [];
        const onText = () => {
          if (submit) submit.disabled = false;
        };
        if (submit) {
          submit.onclick = () => events.push("click");
          if (qwen) submit.dataset.sessionSwitchTarget = "send-query";
          if (site === "DouBao") submit.dataset.testid = "chat_input_send_button";
        }
        form.querySelector("#clear").onclick = () => events.push("wrong");
        editor.onkeydown = (e) => {
          if (e.key === "Enter") events.push("enter");
        };
        editor.oninput = onText;
        if (qwen) {
          if (scenario === "draft") editor.textContent = "向千问提问";
          editor.onpaste = (e) => {
            e.preventDefault();
            editor.innerHTML = '<p><span data-slate-string="true"></span></p>';
            editor.querySelector("span").textContent = e.clipboardData.getData("text/plain");
            onText();
          };
        }
        const addFile = () => {
          const file = document.createElement("input");
          file.type = "file";
          file.hidden = true;
          file.accept = ".txt";
          form.append(file);
          file.onchange = () => {
            events.push("file");
            const card = document.createElement("div");
            card.dataset.attachment = "";
            card.dataset.status = "ready";
            card.innerText = file.files[0].name;
            form.append(card);
            if (scenario === "retain") submit.setAttribute("aria-label", "新建对话");
          };
        };
        if (qwen) {
          const trigger = document.getElementById(uploadId);
          trigger.onpointerdown = () => {
            const menu = document.createElement("div");
            menu.setAttribute("role", "menu");
            menu.setAttribute("aria-labelledby", trigger.id);
            menu.innerHTML =
              '<div role="menuitem">上传图片</div><div role="menuitem">上传文档</div>';
            menu.firstElementChild.onclick = () => events.push("wrong");
            menu.lastElementChild.onclick = () => {
              menu.remove();
              addFile();
            };
            document.body.append(menu);
          };
        } else addFile();
        const files = await window.hub.serializeFiles([
          new File(["有效材料"], "review-ABCD12345678.txt", { type: "text/plain" }),
        ]);
        const config = { id: site };
        if (site === "DeepSeek")
          config.fileSendActions = [
            { type: "waitForSendReady", params: { profile: "deepseek", timeout: 150 } },
          ];
        const result = await window.hub.sendPrompt(
          config,
          { text: "评审任务", files, requireAttachment: true, dispatchId: "dispatch" },
          {
            isFirefox: false,
            signal: new AbortController().signal,
            deadline: Date.now() + 6000,
            notify: (type, data) => {
              if (type === "councilDispatching") events.push(data.id);
            },
          },
        );
        return { events, result, text: editor.value ?? editor.innerText };
      },
      { site, scenario },
    );
  for (const [site, scenario] of [
    ["Qwen", "normal"],
    ["DouBao", "normal"],
    ["DeepSeek", "keyboard"],
  ]) {
    await t.test(site + " · " + scenario, async () => {
      const { result, events } = await run(site, scenario);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.deepEqual(events, ["file", "dispatch", scenario === "keyboard" ? "enter" : "click"]);
    });
  }
  await t.test("千问不能将用户填写的同名文字误判为占位符", async () => {
    const { result, text, events } = await run("Qwen", "draft");
    assert.equal(result.error?.detail, "draft_not_empty");
    assert.equal(text, "向千问提问");
    assert.deepEqual(events, []);
  });
  await t.test("按钮改变用途时拒绝提交，保留已确认的材料和指令", async () => {
    const { result, text, events } = await run("Qwen", "retain");
    assert.equal(result.ok, false);
    assert.equal(text.trim(), "评审任务");
    assert.deepEqual(events, ["file"]);
  });
});
