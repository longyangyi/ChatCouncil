import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";

const config = BUILTIN_CONFIG.chatApps.find((item) => item.id === "Gemini");
const skip = !existsSync(chromium.executablePath()) && "未安装 Chromium";

test("Gemini 互评与整合的异步提交条件", { skip }, async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import {sendPrompt} from "./src/content/send-prompt.js";
      import {serializeFiles} from "./src/shared/file-transfer.js";
      import {installFileReceiver} from "./src/content/file-receiver.js";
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
  const run = async (scenario) => {
    const page = await browser.newPage({ viewport: { width: 347, height: 684 } });
    try {
      await page.route("**/*", (route) => route.abort());
      await page.setContent(`
        <style>input-area-v2,rich-textarea,file-preview{display:block}.ql-editor{height:44px}
        button{width:40px;height:42px}.offscreen{position:absolute;left:-400px}</style>
        <input-area-v2>
          <div id=previews></div>
          <div class=text-input-field>
            <rich-textarea><div class=ql-editor role=textbox contenteditable=true><p><br></p></div>
              <div class=ql-clipboard contenteditable=true tabindex=-1>勿改</div></rich-textarea>
            <images-files-uploader>
              <input class=hidden-file-input type=file hidden accept=".txt">
              <button data-test-id="local-images-files-uploader-button">上传</button>
            </images-files-uploader>
          </div>
          <div aria-hidden=true><button class="send-button submit" aria-label="Send">副本</button></div>
          <button class="send-button offscreen">迁出</button>
          <button aria-label="Voice input">话筒</button>
          <div class=send-button-container></div>
        </input-area-v2>
      `);
      await page.addScriptTag({ content: outputFiles[0].text });
      return await page.evaluate(
        async ({ config, scenario }) => {
          const prompt = "请读取互评附件并给出完整排名。";
          const events = [];
          const controls = document.querySelector(".send-button-container");
          const editor = () => document.querySelector(".ql-editor");
          const previews = document.querySelector("#previews");
          const fileInput = document.querySelector("input[type=file]");
          const button = () => {
            const node = document.createElement("button");
            node.className = "send-button submit";
            node.setAttribute("aria-label", "发送提示");
            node.onclick = () => events.push("click");
            node.onpointerdown = () => node.replaceWith(button());
            return node;
          };
          document.querySelectorAll("button").forEach((node) => {
            node.onclick = () => events.push("wrong");
          });
          const initial = button();
          if (!["delayed", "keyboard", "missing", "revoked", "user"].includes(scenario))
            controls.append(initial);
          if (["disabled", "quill", "remounted"].includes(scenario)) initial.disabled = true;
          if (scenario === "ambiguous") controls.append(button());
          if (scenario === "keyboard") editor().setAttribute("enterkeyhint", "send");
          if (scenario === "quill")
            document.addEventListener("input", (event) => {
              if (
                event.target === editor() &&
                event.data === null &&
                editor().innerText.trim() === prompt
              ) {
                events.push("sync");
                initial.disabled = false;
              }
            });
          document.addEventListener("keydown", (event) => {
            if (event.key === "Enter") events.push("enter");
          });
          fileInput.onchange = () => {
            events.push("upload");
            const card = document.createElement("file-preview");
            card.dataset.status = "ready";
            card.textContent = fileInput.files[0].name;
            previews.append(card);
            if (scenario === "reachedLimit")
              document.querySelector("images-files-uploader button").disabled = true;
            if (scenario === "delayed" || scenario === "revoked" || scenario === "user") {
              setTimeout(() => {
                if (scenario === "revoked") card.remove();
                if (scenario === "user") editor().innerText = "用户已自行修改";
                const submit = button();
                submit.className = "";
                submit.innerHTML = "<mat-icon>send</mat-icon>";
                submit.removeAttribute("aria-label");
                controls.append(submit);
              }, 1850);
            }
            if (scenario === "remounted") {
              setTimeout(() => {
                editor().replaceWith(editor().cloneNode(true));
                initial.remove();
                const stale = button();
                stale.disabled = true;
                controls.append(stale);
                const active = button();
                active.disabled = true;
                controls.append(active);
                setTimeout(() => {
                  active.disabled = false;
                }, 220);
              }, 1750);
            }
          };
          const { sendPrompt, serializeFiles } = window.hub;
          const filename = "review-A1B2C3D4E5F6.txt";
          const files = await serializeFiles([
            new File(["完整材料"], filename, { type: "text/plain" }),
          ]);
          const short = ["missing", "disabled", "ambiguous"].includes(scenario);
          const result = await sendPrompt(
            config,
            { requireAttachment: true, dispatchId: "job", text: prompt, files },
            {
              signal: new AbortController().signal,
              deadline: Date.now() + (short ? 3000 : 8500),
              notify: (event, data) => {
                if (event === "councilDispatching") events.push(data.id);
              },
            },
          );
          // 模拟目标网页接收 click 却迟迟不清空草稿。不得假设本次点击已被拒绝并继续按回车。
          if (scenario === "noAck") await new Promise((resolve) => setTimeout(resolve, 1100));
          return {
            result,
            events,
            text: editor().innerText.trim(),
            prompt,
            clipboard: document.querySelector(".ql-clipboard").innerText,
          };
        },
        { config, scenario },
      );
    } finally {
      await page.close();
    }
  };
  for (const scenario of [
    "delayed",
    "remounted",
    "quill",
    "reachedLimit",
    "noAck",
    "keyboard",
    "revoked",
    "user",
    "ambiguous",
    "disabled",
    "missing",
  ]) {
    await t.test(scenario, async () => {
      const { result, events, text, prompt, clipboard } = await run(scenario);
      const info = JSON.stringify({ scenario, events, result });
      assert.equal(clipboard, "勿改", info);
      if (["revoked", "user", "ambiguous", "disabled", "missing"].includes(scenario)) {
        assert.equal(result.ok, false, info);
        assert.deepEqual(events, ["upload"], info);
        if (scenario === "user") assert.equal(text, "用户已自行修改");
        if (["disabled", "ambiguous", "missing"].includes(scenario)) {
          assert.ok(["button_disabled", "button_not_found"].includes(result.error.detail), info);
          assert.equal(text, prompt, info);
        }
      } else {
        assert.equal(result.ok, true, info);
        assert.deepEqual(
          events,
          [
            "upload",
            ...(scenario === "quill" ? ["sync"] : []),
            "job",
            scenario === "keyboard" ? "enter" : "click",
          ],
          info,
        );
        assert.equal(text, prompt);
      }
    });
  }
});
