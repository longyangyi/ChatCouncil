import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";

const skip = !existsSync(chromium.executablePath()) && "未安装 Chromium";
test("Gemini 在同会话先接收文档，再填写并核对指令", { skip }, async (t) => {
  const config = BUILTIN_CONFIG.chatApps.find((item) => item.id === "Gemini");
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import {sendPrompt} from "./src/content/send-prompt.js";
      import {installFileReceiver} from "./src/content/file-receiver.js";
      import {serializeFiles} from "./src/shared/file-transfer.js";
      installFileReceiver();
      window.runTest=async (config,prompt,name)=>sendPrompt(config,{
        files:await serializeFiles([new File(["完整材料"],name,{type:"text/plain"})]),
        text:prompt,requireAttachment:true,dispatchId:"dispatch"
      },{isFirefox:false,signal:new AbortController().signal,deadline:Date.now()+8000});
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
  for (const mode of ["重建编辑器", "两次清空", "忽略直接输入", "用户草稿", "整合指令"]) {
    await t.test(mode, async () => {
      const page = await browser.newPage({ viewport: { width: 418, height: 560 } });
      try {
        await page.route("**/*", (route) => route.abort());
        await page.setContent(`
        <style>input-area-v2,rich-textarea,file-preview{display:block}.ql-editor{height:52px}button{min-height:28px}</style>
        <input-area-v2><div id="previews"></div><div class="text-input-field">
          <rich-textarea><div class="ql-clipboard" tabindex="-1" aria-hidden="true" contenteditable="true">保持不变</div>
            <div class="ql-editor" role="textbox" contenteditable="true"><p><br></p></div></rich-textarea>
          <images-files-uploader><input class="hidden-file-input" type="file" multiple accept=".txt" hidden></images-files-uploader>
          <button class="send-button" aria-label="发送消息" disabled>发送</button>
        </div></input-area-v2>`);
        await page.addScriptTag({ content: outputFiles[0].text });
        const data = await page.evaluate(
          async ({ config, mode }) => {
            const prompt =
              mode === "整合指令"
                ? "请阅读本轮 TXT，按 FINAL 格式整合。"
                : "请按本轮 TXT 中的 REVIEW 格式完整评审。";
            const fileName = (mode === "整合指令" ? "final" : "review") + "-0123456789AB.txt";
            const editor = () => document.querySelector(".ql-editor");
            const send = document.querySelector(".send-button");
            const events = [];
            let fills = 0;
            const sync = () => {
              send.disabled = editor()?.innerText.trim() !== prompt;
            };
            document.addEventListener("input", (event) => {
              if (event.target !== editor()) return;
              fills++;
              events.push("输入");
              if (mode === "两次清空" && fills <= 2) {
                const old = editor();
                setTimeout(() => {
                  old.innerHTML = "<p><br></p>";
                  sync();
                }, 90);
              }
              sync();
            });
            if (mode === "忽略直接输入") document.execCommand = () => false;
            send.onclick = () => events.push("发送:" + editor().innerText.trim());
            document.querySelector("input[type=file]").onchange = (e) => {
              events.push("附件:" + e.target.files[0].name);
              const card = document.createElement("file-preview");
              card.dataset.status = "uploading";
              card.textContent = e.target.files[0].name;
              document.querySelector("#previews").append(card);
              if (mode === "重建编辑器") {
                const old = editor();
                old.remove();
                setTimeout(() => {
                  document.querySelector("rich-textarea").append(old.cloneNode(true));
                }, 560);
              }
              setTimeout(() => {
                card.dataset.status = "ready";
                if (mode === "用户草稿") editor().innerText = "保留我的文字";
                sync();
              }, 410);
            };
            const result = await window.runTest(config, prompt, fileName);
            return {
              result,
              events,
              value: editor().innerText.trim(),
              clipboard: document.querySelector(".ql-clipboard").innerText,
              prompt,
              fileName,
            };
          },
          { config, mode },
        );
        assert.equal(data.events[0], "附件:" + data.fileName);
        assert.equal(data.events.filter((x) => x.startsWith("附件:")).length, 1);
        assert.equal(data.clipboard, "保持不变");
        if (mode === "用户草稿") {
          assert.equal(data.result.ok, false);
          assert.equal(data.value, "保留我的文字");
          assert.equal(data.events.length, 1);
        } else {
          assert.equal(data.result.ok, true, JSON.stringify(data.result.error));
          assert.deepEqual(
            data.events.filter((v) => v.startsWith("发送:")),
            ["发送:" + data.prompt],
          );
          assert.equal(data.value, data.prompt);
        }
      } finally {
        await page.close();
      }
    });
  }
});
