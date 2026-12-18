import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";

const config = BUILTIN_CONFIG.chatApps.find((site) => site.id === "HunYuan");
const fileName = "review-A1B2C3D4E5F6.txt";
const offline = { skip: !existsSync(chromium.executablePath()) && "未安装本地 Chromium" };

// 复现元宝 Quill、独立菜单、延迟创建文件控件和编辑器外层的文件轮播区。
// 不使用站点的网络请求、登录或个人浏览器配置。
test("元宝中英文入口与文档卡片状态", offline, async (t) => {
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
  const run = async (mode) => {
    const page = await browser.newPage({
      viewport: { width: mode === "zh" ? 1000 : 392, height: 780 },
    });
    try {
      await page.route("**/*", (route) => route.abort());
      await page.setContent(`
      <style>#yuanbao-send-btn,button,.ql-editor{min-height:36px;min-width:30px}</style>
      <article><div class="styles_messageFile__old"><span>review-A1B2C3D4E5F6.txt</span></div></article>
      <section id=searchbar-editor>
        <div class="InputAuxiliaryUI_root__x"><div class="FileList_inputFileList__test"></div></div>
        <div data-new-input-card>
          <div id=search-bar><div class="ql-editor ql-blank" contenteditable=true enterkeyhint=send><p><br></p></div></div>
          <div data-new-input-control="add-tools">
            <button type=button data-new-input-control=add-tools-trigger aria-expanded=false>Add</button>
          </div>
          <div data-new-input-control=send><div id=yuanbao-send-btn aria-label=Send></div></div>
          <input hidden type=file id=unrelated>
        </div>
      </section>`);
      await page.addScriptTag({ content: outputFiles[0].text });
      return await page.evaluate(
        async ({ mode, config, fileName }) => {
          const events = [];
          const editor = document.querySelector(".ql-editor");
          const trigger = document.querySelector("button");
          const list = document.querySelector(".FileList_inputFileList__test");
          const send = document.querySelector("#yuanbao-send-btn");
          const expected = "请阅读所附 TXT 后独立评审";
          const twice = mode === "twice" || mode === "cleared";
          let currentControl;
          const controls = [];
          if (twice) document.querySelector("#unrelated").remove();

          const installMenu = () => {
            trigger.ariaExpanded = "true";
            const menu = document.createElement("div");
            menu.setAttribute("role", "menu");
            menu.setAttribute("data-prevent-quill-blur", "true");
            document.body.append(menu);
            for (const label of mode === "zh"
              ? ["联网搜索", "上传图片", "本地文件"]
              : ["Search", "Upload Image", "Local Files"]) {
              const choice = document.createElement("button");
              choice.setAttribute("role", "menuitem");
              choice.textContent = label;
              if (mode === "disabled" && label === "Local Files")
                choice.setAttribute("aria-disabled", "true");
              menu.append(choice);
              choice.onclick = () => {
                events.push(label);
                menu.remove();
                trigger.ariaExpanded = "false";
                setTimeout(() => {
                  const file = document.createElement("input");
                  file.hidden = true;
                  file.type = "file";
                  file.id = "correct";
                  file.accept = ".pdf,.txt";
                  controls.push(file);
                  if (twice) file.id = "picker-" + controls.length;
                  currentControl = file;
                  document.body.append(file);
                  file.click();
                }, 95);
              };
            }
          };
          trigger.onclick = installMenu;
          if (mode === "open") installMenu();
          const row = (name = fileName) => {
            const node = document.createElement("div");
            node.className = "FileList_inputFileListItem__v3";
            node.innerHTML =
              '<div class="FileList_inputFileListItemPdfInfoName__v3">review-a1b2c3d4e5f6</div><div class="FileList_inputFileListItemClose__z">×</div>';
            node.firstChild.textContent = name.slice(0, -4).toLowerCase();
            list.append(node);
            return node;
          };
          if (mode === "draft") row().firstChild.textContent = "previous.txt";
          document.addEventListener("change", (event) => {
            if (event.target.type !== "file") return;
            const input = event.target;
            events.push(input.id + ":" + input.files[0].name);
            // 上一次生成的 input 没有卸载，但它的上传监听已经被网站移除。
            if (input !== currentControl) return;
            const card = row(input.files[0].name);
            if (mode === "cleared") input.value = "";
            if (mode === "duplicate") row();
            if (mode === "failed")
              card.insertAdjacentHTML("beforeend", '<div class="FileList_uploadFail__v3">!</div>');
            else if (mode === "pending")
              card.insertAdjacentHTML(
                "beforeend",
                '<div class="FileList_inputFileListItemStatus__v3">73%</div>',
              );
            else
              card.insertAdjacentHTML(
                "beforeend",
                '<div class="FileList_finishShowCount__v3"><span class="FileList_fileType__v3">TXT</span> 250 字</div>',
              );
          });
          editor.onpaste = (event) => {
            events.push("paste");
            event.preventDefault();
          };
          editor.onkeydown = (event) => {
            if (event.key === "Enter") events.push("enter");
          };
          send.onclick = () => {
            events.push("sent");
            if (twice) {
              editor.innerHTML = "<p><br></p>";
              document.querySelector("article").append(...list.children);
              currentControl = undefined;
            }
          };
          const files = await window.hub.serializeFiles([
            new File(["模拟文件内容"], fileName, { type: "text/plain" }),
          ]);
          const result = await window.hub.sendPrompt(
            config,
            { text: expected, files, dispatchId: "job-1", requireAttachment: true },
            {
              signal: new AbortController().signal,
              deadline: Date.now() + (mode === "pending" ? 1800 : 6000),
              notify: (key, value) => {
                if (key === "councilDispatching") events.push(value.id);
              },
            },
          );
          if (!twice || !result.ok) return { result, events };
          const finalFiles = await window.hub.serializeFiles([
            new File(["有效评语和排名"], "final-123456ABCDEF.txt", { type: "text/plain" }),
          ]);
          const final = await window.hub.sendPrompt(
            config,
            {
              text: "请根据整合材料给出结论",
              files: finalFiles,
              dispatchId: "job-2",
              requireAttachment: true,
            },
            {
              signal: new AbortController().signal,
              deadline: Date.now() + 5500,
              notify: (key, value) => {
                if (key === "councilDispatching") events.push(value.id);
              },
            },
          );
          return {
            result: final,
            events,
            filenames: controls.map((input) => input.files[0]?.name ?? ""),
          };
        },
        { mode, config, fileName },
      );
    } finally {
      await page.close();
    }
  };
  for (const mode of ["twice", "cleared"]) {
    await t.test("同会话连续评审和整合，每次使用本地文件菜单新建的控件 · " + mode, async () => {
      const { result, events, filenames } = await run(mode);
      const info = JSON.stringify({ result, events, filenames });
      assert.equal(result.ok, true, info);
      assert.deepEqual(
        events,
        [
          "Local Files",
          "picker-1:" + fileName,
          "job-1",
          "sent",
          "Local Files",
          "picker-2:final-123456ABCDEF.txt",
          "job-2",
          "sent",
        ],
        info,
      );
      assert.deepEqual(
        filenames,
        mode === "twice" ? [fileName, "final-123456ABCDEF.txt"] : ["", ""],
        info,
      );
    });
  }
  for (const mode of ["zh", "en", "open", "failed", "pending", "disabled", "duplicate", "draft"]) {
    await t.test(mode, async () => {
      const { result, events } = await run(mode);
      const info = JSON.stringify({ mode, result, events });
      if (["zh", "en", "open"].includes(mode)) {
        assert.equal(result.ok, true, info);
        assert.deepEqual(
          events,
          [mode === "zh" ? "本地文件" : "Local Files", "correct:" + fileName, "job-1", "sent"],
          info,
        );
      } else {
        const code = {
          failed: "upload_rejected",
          pending: "upload_pending",
          disabled: "upload_rejected",
          duplicate: "upload_duplicate",
          draft: "upload_duplicate",
        }[mode];
        assert.equal(result.error?.detail, code, info);
        assert.ok(
          !events.includes("sent") && !events.includes("job-1") && !events.includes("enter"),
          info,
        );
      }
    });
  }
});
