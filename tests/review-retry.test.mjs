import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const oldName = "review-A1B2C3D4E5F6.txt";
const newName = "review-ABCDEF123456.txt";
const prompt = "仅评审本条消息附件";
const skip = !existsSync(chromium.executablePath()) && "未安装本地 Chromium";

test("重传只处理当前页面上一次由扩展生成的草稿和文件", { skip }, async (t) => {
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
  const run = async (scenario) => {
    const page = await browser.newPage();
    try {
      await page.route("**/*", (route) => route.abort());
      await page.setContent(`
        <article data-role="assistant"><div data-attachment>历史附件<button>删除</button></div></article>
        <form><textarea id=editor></textarea>
        <input type=file hidden accept=".txt"><button type=button id=send>发送</button>
        <div id=cards></div></form>`);
      await page.addScriptTag({ content: outputFiles[0].text });
      const result = await page.evaluate(
        async ({ scenario, oldName, newName, prompt }) => {
          const editor = document.querySelector("textarea");
          const picker = document.querySelector("input");
          const send = document.querySelector("#send");
          const cards = document.querySelector("#cards");
          const events = [];
          let card;
          const userText = "用户自己的草稿";
          const attach = (name) => {
            card = document.createElement("div");
            card.dataset.attachment = "";
            card.dataset.status = name === oldName && scenario === "failed" ? "failed" : "ready";
            const label = document.createElement("span");
            label.textContent = scenario === "truncated" ? "review-A1B2…E5F6.txt" : name;
            const remove = document.createElement("button");
            remove.type = scenario === "submitButton" ? "submit" : "button";
            remove.setAttribute("aria-label", scenario === "unsafe" ? "清空会话" : "移除附件");
            if (scenario === "disabled") remove.disabled = true;
            remove.onclick = () => {
              events.push("remove:" + name);
              if (scenario === "ignored") return;
              if (scenario === "during") editor.value = userText;
              card.remove();
            };
            // Gemini 的失败卡片可能直接包含文件名文本节点和一个移除按钮，外层还有预览区。
            if (scenario === "failed") {
              remove.setAttribute("aria-label", "Remove file");
              card.append(label.textContent, remove);
            } else card.append(label, remove);
            if (scenario === "ambiguous") card.append(remove.cloneNode(true));
            cards.append(card);
          };
          document.querySelector("article button").onclick = () => events.push("history");
          document.querySelector("form").onsubmit = (event) => {
            event.preventDefault();
            events.push("unsafeSubmit");
          };
          picker.onchange = () => {
            const name = picker.files[0].name;
            events.push("file:" + name);
            if (scenario !== "noCard" || name !== oldName) attach(name);
          };
          send.onclick = () => {
            events.push("send:" + picker.files[0].name);
            if (picker.files[0].name === newName) {
              card.remove();
              editor.value = "";
            }
          };
          const dispatch = async (name, retryOf) => {
            const files = await window.hub.serializeFiles([
              new File(["离线测试"], name, { type: "text/plain" }),
            ]);
            return window.hub.sendPrompt(
              { id: "DeepSeek", inputSelector: "#editor", sendButtonSelector: "#send" },
              { files, text: prompt, requireAttachment: true, dispatchId: name, retryOf },
              {
                signal: new AbortController().signal,
                deadline: Date.now() + (scenario === "noCard" && name === oldName ? 1200 : 5000),
              },
            );
          };
          if (scenario === "unowned") {
            attach(oldName);
            editor.value = prompt;
          } else {
            const prior = await dispatch(oldName);
            if (scenario === "failed" || scenario === "noCard") {
              if (prior.ok) throw Error("预设故障未发生");
            } else if (!prior.ok) throw Error(JSON.stringify(prior));
          }
          if (scenario === "user") editor.value = userText;
          if (scenario === "other")
            cards.insertAdjacentHTML(
              "beforeend",
              "<div data-attachment>个人材料.pdf<button>移除</button></div>",
            );
          if (scenario === "replaced") card.replaceWith(card.cloneNode(true));
          if (scenario === "changedChat") location.hash = "#/different";
          if (scenario === "manualClear") {
            cards.replaceChildren();
            picker.value = "";
            editor.value = "";
          }
          if (scenario === "otherFile") {
            const transfer = new DataTransfer();
            transfer.items.add(new File(["other"], oldName, { type: "text/plain" }));
            picker.files = transfer.files;
          }
          const retry = {
            filename: scenario === "wrong" ? "review-111111111111.txt" : oldName,
            prompt,
          };
          window.retry = async () => {
            const response = await dispatch(newName, retry);
            return { response, events: [...events], text: editor.value, cards: cards.innerText };
          };
          return { previousEvents: events };
        },
        { scenario, oldName, newName, prompt },
      );
      if (scenario === "retyped") {
        await page.locator("#editor").fill("我改过");
        await page.locator("#editor").fill(prompt);
      }
      const outcome = await page.evaluate(() => window.retry());
      if (scenario === "ignored" || scenario === "normal") {
        const twice = await page.evaluate(() => window.retry());
        assert.equal(twice.response.ok, false);
        assert.deepEqual(twice.events, outcome.events);
      }
      return { ...outcome, previousEvents: result.previousEvents };
    } finally {
      await page.close();
    }
  };

  for (const scenario of [
    "normal",
    "failed",
    "noCard",
    "manualClear",
    "user",
    "retyped",
    "other",
    "otherFile",
    "unsafe",
    "submitButton",
    "disabled",
    "ambiguous",
    "unowned",
    "wrong",
    "truncated",
    "changedChat",
    "replaced",
    "ignored",
    "during",
  ]) {
    await t.test(scenario, async () => {
      const { response, events, text, cards, previousEvents } = await run(scenario);
      const detail = JSON.stringify({ scenario, response, events, text, cards });
      const delta = events.slice(previousEvents.length);
      if (["normal", "failed", "noCard", "manualClear"].includes(scenario)) {
        assert.ok(response.ok, detail);
        assert.deepEqual(
          delta,
          [
            ...(["noCard", "manualClear"].includes(scenario) ? [] : ["remove:" + oldName]),
            "file:" + newName,
            "send:" + newName,
          ],
          detail,
        );
      } else {
        assert.equal(response.ok, false, detail);
        assert.ok(
          ["draft_not_empty", "upload_cleanup_required"].includes(response.error.detail),
          detail,
        );
        assert.deepEqual(
          delta,
          ["ignored", "during"].includes(scenario) ? ["remove:" + oldName] : [],
          detail,
        );
        if (scenario === "user" || scenario === "during") assert.equal(text, "用户自己的草稿");
        if (scenario === "other") assert.match(cards, /个人材料/);
        if (scenario === "retyped") assert.equal(text, prompt);
      }
    });
  }
});
