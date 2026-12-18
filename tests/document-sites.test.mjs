import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";

const sites = {
  DeepSeek: `<form><div class="ds-chat-input">
    <textarea id="chat-input"></textarea>
    <input hidden type=file accept="image/*">
    <input hidden type=file accept=".txt" data-correct>
    <button type="button" class="ds-button--primary send-button" aria-label="Send"></button>
    <div id="previews"></div>
  </div></form>`,
  ChatGPT: `<form><div id="composer-background"><div id="prompt-textarea" class="ProseMirror" contenteditable=true></div>
     <input hidden type=file accept="image/*" id="upload-photos">
     <button type=button data-testid="send-button" aria-label="Send prompt"></button>
     <div id="previews"></div></div></form><input type=file hidden multiple id="upload-files" data-correct>`,
  Gemini: `<input-area-v2><div class="text-input-field"><rich-textarea>
    <div class="ql-clipboard" contenteditable=true tabindex=-1>勿改</div>
    <div class="ql-editor ql-blank" role=textbox contenteditable=true></div></rich-textarea>
    <div class="hidden-uploader" aria-hidden=true><uploader>
      <input class="hidden-file-input" type=file hidden multiple accept="image/*,video/*">
      <input class="hidden-file-input" type=file hidden multiple accept=".txt,.pdf">
      <images-files-uploader><button data-test-id="local-images-files-uploader-button">上传文件</button>
      <input class="hidden-file-input" type=file hidden multiple accept=".txt,.pdf" data-correct></images-files-uploader>
    </uploader></div><button class="send-button" aria-label="Send message">send</button>
    </div><div id="previews"></div></input-area-v2>`,
  HunYuan: `<section id=searchbar-editor><div data-new-input-card>
    <div id=search-bar><div class=ql-editor contenteditable=true enterkeyhint=send></div></div>
    <button type=button data-new-input-control=add-tools-trigger>添加</button>
    <div id=yuanbao-send-btn aria-label=发送></div><div id=previews></div>
    <input hidden type=file accept=".png,.jpg">
  </div></section>`,
  ChatGLM: `<div class=chat-sender><div class=input-box-wrapper><div class=input-area>
    <div class=upload-attachment-picker><input class=file-input type=file multiple hidden data-correct><div class="upload-list"></div></div>
    <input hidden type=file multiple class="user-profile-edit-dialogs__hidden-input">
    <textarea class=el-textarea__inner></textarea>
    <button class=send-button aria-label=发送></button>
    </div><div id=previews></div></div></div>`,
};
const html = `
  <style>
    body { margin:0 }
    rich-textarea,input-area-v2,images-files-uploader,file-preview { display: block }
    [contenteditable],textarea{width:90%;height:45px}
    button,#yuanbao-send-btn {min-width:30px;min-height:30px}
    .hidden-uploader { display:none }
  </style>
  <nav><input type=file accept=.txt id=avatar hidden></nav>
  <article><div data-attachment data-status=ready>review-AABBCCDDEEFF.txt</div></article>
`;
const filename = "review-AABBCCDDEEFF.txt";
const skip = !existsSync(chromium.executablePath()) && "未安装本地 Chromium";
test("五站在当前会话选择文档入口，并保留上传、预填和提交边界", { skip }, async (t) => {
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
  const perform = async (id, mode) => {
    const page = await browser.newPage({
      viewport: { width: mode === "prepare" ? 356 : 1012, height: 700 },
    });
    try {
      await page.route("**/*", (route) => route.abort());
      await page.setContent(html + sites[id]);
      await page.addScriptTag({ content: outputFiles[0].text });
      return await page.evaluate(
        async ({ config, mode, filename }) => {
          const { sendPrompt, serializeFiles } = window.hub;
          const text = "评审当前文档";
          const events = [];
          const send = document.querySelector(
            "[data-testid=send-button],button.send-button,#yuanbao-send-btn",
          );
          const editor = document.querySelector("#prompt-textarea,.ql-editor,textarea");
          const enable = () => {
            send.removeAttribute("aria-disabled");
            send.classList.remove("send-button--disabled", "SendButton_disabled__abc");
          };
          if (mode === "draft")
            editor.tagName === "TEXTAREA"
              ? (editor.value = "用户未发草稿")
              : (editor.textContent = "用户未发草稿");
          if (mode === "login")
            document.body.insertAdjacentHTML(
              "beforeend",
              '<button class="general-home__login-button">登录</button>',
            );
          if (mode === "stop") send.classList.add("send-button--stop");
          if (mode === "existing")
            document.querySelector(".upload-list").innerHTML =
              '<div class="upload-card">已有文件.pdf</div>';
          if (mode === "blocked")
            document.querySelector("[data-test-id=local-images-files-uploader-button]").disabled =
              true;
          send.addEventListener("click", (event) => {
            event.preventDefault();
            events.push("sent");
          });
          editor.onkeydown = (e) => {
            if (e.key === "Enter") events.push("enter");
          };
          const tools = document.querySelector("[data-new-input-control]");
          if (tools)
            tools.onclick = () => {
              const menu = document.createElement("div");
              menu.setAttribute("role", "menu");
              menu.innerHTML =
                '<button role="menuitem">联网搜索</button><button role="menuitem"><svg><path d="M28.8398 6.39941"></path></svg>上传图片</button><button role="menuitem">本地文件</button>';
              document.body.append(menu);
              menu.children[1].onclick = () => events.push("image-only");
              menu.children[2].onclick = () => {
                events.push("local");
                menu.remove();
                setTimeout(() => {
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = ".txt,.doc,.pdf";
                  input.hidden = true;
                  input.dataset.correct = "";
                  document.body.append(input);
                  input.click();
                }, 75);
              };
            };
          document.addEventListener("change", (event) => {
            const input = event.target;
            if (input.type !== "file") return;
            if (!input.hasAttribute("data-correct")) {
              events.push("wrong-file");
              return;
            }
            const file = input.files[0];
            events.push(file.name);
            if (mode === "ignored") return;
            if (["noStatus", "parseFailure", "removed", "parsing"].includes(mode)) {
              const row = document.createElement("div");
              row.className = "upload-card";
              row.innerHTML =
                '<div class="upload-card__icon"></div><div class="upload-card__info"><span class="upload-card__name">' +
                file.name.slice(0, -4).toLowerCase() +
                '</span><span class="upload-card__meta">TXT</span></div>';
              document.querySelector(".upload-list").append(row);
              if (mode === "parseFailure")
                row.insertAdjacentHTML(
                  "beforeend",
                  '<div class="upload-card__status is-error">此文档已被拒绝</div>',
                );
              if (mode === "parsing")
                row.insertAdjacentHTML(
                  "beforeend",
                  '<div class="upload-card__status">正在解析文档…</div>',
                );
              if (mode === "removed") setTimeout(() => row.remove(), 800);
              return;
            }
            send.setAttribute("aria-disabled", "true");
            const card = document.createElement(config.id === "Gemini" ? "file-preview" : "div");
            if (config.id === "ChatGLM") send.classList.add("send-button--disabled");
            if (config.id === "HunYuan") send.classList.add("SendButton_disabled__abc");
            if (config.id === "ChatGPT") card.dataset.testid = "file-pill";
            card.className = "upload-file-item";
            card.innerHTML =
              "<span>" +
              file.name.slice(0, -4) +
              '</span><span>TXT</span><button aria-label="Remove file">×</button>';
            const progress = document.createElement("div");
            progress.setAttribute("role", "progressbar");
            progress.textContent = "上传中";
            card.append(progress);
            document.querySelector("#previews").append(card);
            setTimeout(() => {
              if (mode === "failed") {
                card.dataset.status = "failed";
                return;
              }
              events.push("ready");
              progress.remove();
              enable();
            }, 350);
          });
          const files = await serializeFiles([
            new File(["完整材料"], filename, { type: "text/plain" }),
          ]);
          const result = await sendPrompt(
            config,
            {
              text,
              files,
              requireAttachment: true,
              prepareOnly: mode === "prepare",
              dispatchId: "check",
            },
            {
              isFirefox: false,
              signal: new AbortController().signal,
              deadline:
                Date.now() + (["ignored", "removed", "parsing"].includes(mode) ? 1800 : 5500),
              notify: (type, data) => {
                if (type === "councilDispatching") events.push(data.id);
              },
            },
          );
          return {
            events,
            result,
            text: editor.value ?? editor.innerText,
            clipboard: document.querySelector(".ql-clipboard")?.innerText,
          };
        },
        { config: BUILTIN_CONFIG.chatApps.find((c) => c.id === id), mode, filename },
      );
    } finally {
      await page.close();
    }
  };
  await Promise.all(
    Object.keys(sites).map(async (id) => {
      for (const mode of ["prepare", "submit", "draft", "ignored", "failed"]) {
        const { events, result, text, clipboard } = await perform(id, mode);
        const info = JSON.stringify({ id, mode, events, result });
        if (id === "Gemini") assert.equal(clipboard, "勿改", info);
        if (mode === "draft") {
          assert.equal(text, "用户未发草稿", info);
          assert.equal(result.error?.detail, "draft_not_empty", info);
          assert.deepEqual(events, [], info);
        } else if (["ignored", "failed"].includes(mode)) {
          assert.equal(result.ok, false, info);
          assert.equal(result.attached, false, info);
          assert.equal(events.filter((v) => v === filename).length, 1, info);
          assert.ok(
            !events.some((v) => ["sent", "enter", "check", "image-only", "wrong-file"].includes(v)),
            info,
          );
        } else {
          assert.equal(text, "评审当前文档", info);
          assert.equal(result.ok, true, info);
          assert.equal(result.status, mode === "prepare" ? "prepared" : "executed", info);
          assert.deepEqual(
            events,
            [
              ...(id === "HunYuan" ? ["local"] : []),
              filename,
              "ready",
              ...(mode === "submit" ? ["check", "sent"] : []),
            ],
            info,
          );
        }
      }
    }),
  );
  const noStatus = await perform("ChatGLM", "noStatus");
  assert.equal(noStatus.result.ok, true, JSON.stringify(noStatus));
  assert.deepEqual(noStatus.events, [filename, "check", "sent"]);
  for (const [mode, detail] of Object.entries({
    login: "login",
    stop: "button_disabled",
    existing: "upload_duplicate",
    parseFailure: "upload_rejected",
    removed: "upload_removed",
    parsing: "upload_pending",
  })) {
    const { result, events } = await perform("ChatGLM", mode);
    assert.equal(result.error?.detail, detail, JSON.stringify({ mode, result, events }));
    assert.ok(!events.some((v) => ["check", "enter", "sent"].includes(v)), mode);
  }
  const blocked = await perform("Gemini", "blocked");
  assert.equal(blocked.result.error?.detail, "login");
  assert.deepEqual(blocked.events, []);
});
