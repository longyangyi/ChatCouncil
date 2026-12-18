import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const root = path.resolve(process.env.SCH_EXTENSION_DIR || "dist/chrome");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
assert.ok(manifest.background?.service_worker, "需要已构建的 Chromium 扩展目录");

const early = process.argv.includes("--early");
const timeoutCase = process.argv.includes("--timeout");
const partial = process.argv.includes("--partial") || timeoutCase;
const importCase = process.argv.includes("--import");
const retryUpload = process.argv.includes("--retry-upload");
const rankTimeout = process.argv.includes("--rank-timeout");
const winner = process.argv.find((a) => a.startsWith("--winner="))?.split("=")[1] ?? "ChatGLM";
const verifyParallel = process.argv.includes("--winner=Gemini");
const uploadEvents = [];
const manual = process.argv.includes("--manual");
const two = process.argv.includes("--two");
assert.ok(
  [partial, manual, two, importCase, retryUpload, rankTimeout, early].filter(Boolean).length <= 1,
  "请分别运行不同场景",
);
let manualConfirmed = false;
const mode = two
  ? "仅打开智谱和 DeepSeek 并自动互评"
  : partial
    ? "仅两站完成"
    : manual
      ? "手动互评与手动整合"
      : retryUpload
        ? "Gemini 单站重新上传"
        : "五站自动互评";
const question = "如何整理常用资料？".repeat(manual ? 25 : 1);
const finalText = "离线整合结果：先按场景分类，补充标签，再按月份归档。".repeat(manual ? 60 : 1);
// 模拟评审者具有相同的偏好。轮流让五个站点取得最高分，复核各站能否连续上传及整合。
const sites = new Map([
  ["chatglm.cn", { id: "ChatGLM", answer: "按月归档并定期备份。" }],
  ["chat.deepseek.com", { id: "DeepSeek", answer: "按常用场景划分目录。" }],
  [
    "chatgpt.com",
    {
      id: "ChatGPT",
      answer: "先给常用资料建立索引。" + "标签可帮助检索。".repeat(3200) + "长文完整结尾。",
    },
  ],
  ["gemini.google.com", { id: "Gemini", answer: "加入项目和主题标签。" }],
  ["yuanbao.tencent.com", { id: "HunYuan", answer: "保留一份目录清单。" }],
]);
if (two) {
  for (const [host, site] of sites) {
    if (site.id !== "ChatGLM" && site.id !== "DeepSeek") sites.delete(host);
  }
}
const candidates = [...sites.values()].slice(0, partial ? 2 : sites.size);
assert.ok(candidates.some((c) => c.id === winner));
candidates.sort((a, b) => Number(b.id === winner) - Number(a.id === winner));
const count = candidates.length;
// 只用实际有效投票者计算他评基准。排名超时场景的无效票位于中间，不能假定是最后一名。
const validVoters = candidates.filter((site, index) =>
  early ? index < 2 : !rankTimeout || site.id !== "Gemini",
);
const voters = validVoters.length;
const manualReplies = new Map();
const tokens = new Set();
const originalChats = new Map();
const requests = [];
const history = Array.from({ length: 12 }, (_, i) => [
  ["user", "早期问题 " + i, "history-" + i + ".txt"],
  ["assistant", "早期回答 " + i + "。这段历史记录不应混入材料。", ""],
]).flat();

// 仅使用 route.fulfill 返回的本地模拟站。为每个平台设置专用的控件和干扰项。
const editors = {
  ChatGPT: `<div id="composer-background">
    <div id="prompt-textarea" class="ProseMirror" contenteditable="true"></div>
    <input hidden type="file" accept="image/*" id="upload-photos">
    <button type="button" data-testid="send-button" aria-label="Send prompt">发送</button>
    <div id="previews"></div></div>`,
  Gemini: `<input-area-v2><div class="text-input-field"><rich-textarea>
    <div class="ql-clipboard" contenteditable="true" tabindex="-1">勿改</div>
    <div class="ql-editor ql-blank" role="textbox" contenteditable="true"></div></rich-textarea>
    <div class="hidden-uploader" aria-hidden="true"><uploader>
      <input class="hidden-file-input" type="file" hidden multiple accept="image/*,video/*">
      <input class="hidden-file-input" type="file" hidden multiple accept=".txt,.pdf">
      <images-files-uploader><button type="button" data-test-id="local-images-files-uploader-button">上传文件</button>
      <input class="hidden-file-input" type="file" hidden multiple accept=".txt,.pdf" data-document></images-files-uploader>
    </uploader></div><button type="button" class="send-button" aria-label="Send message">发送</button>
    </div><div id="previews"></div></input-area-v2>`,
  HunYuan: `<section id="searchbar-editor"><div data-new-input-card>
    <div id="search-bar"><div class="ql-editor" contenteditable="true" enterkeyhint="send"></div></div>
    <button type="button" data-new-input-control="add-tools-trigger">添加</button>
    <div id="yuanbao-send-btn" aria-label="发送"></div><div id="previews"></div>
    <input hidden type="file" accept=".png,.jpg">
  </div></section>`,
  ChatGLM: `<div class="chat-footer"><div class="chat-sender"><div class="input-box-wrapper"><div class="input-area">
    <div class="upload-attachment-picker"><input class="file-input" type="file" multiple hidden data-document><div class="upload-list" id="previews"></div></div>
    <div class="chat-textarea"><textarea class="el-textarea__inner" placeholder="和我聊聊天吧～"></textarea></div>
    <div class="send-action"><button type="button" class="send-button" aria-label="发送"></button></div>
    </div></div></div></div><input type="file" multiple class="user-profile-edit-dialogs__hidden-input" accept="image/*" hidden>`,
  DeepSeek: `<div class="ds-chat-input">
    <textarea aria-label="Chat message" id="chat-input" placeholder="输入消息"></textarea>
    <input type="file" hidden accept="image/*"><input type="file" multiple hidden accept=".txt,text/plain" data-document>
    <button class="ds-button--primary send-button" aria-label="Send message" type="button">发送</button>
    <div id="previews"></div></div>`,
};

// 在模拟站中捕获真实的 change/submit 事件。不要直接调用扩展的发送、解析或计票函数。
function mockChat(history, siteId, two, rejectFirst, verifyParallel) {
  const session = crypto.randomUUID();
  document.documentElement.dataset.session = session;
  const form = document.querySelector("form");
  const box = form.querySelector("textarea,#prompt-textarea,.ql-editor");
  const send = form.querySelector(
    '[data-testid="send-button"],button.send-button,#yuanbao-send-btn',
  );
  const previews = form.querySelector("#previews");
  let attachment;
  let uploadCount = 0;

  function message(role, text, code = false, filename = "") {
    const row = document.createElement("div");
    row.dataset.testRole = role;
    const user = role === "user";
    if (siteId === "ChatGPT") row.dataset.messageAuthorRole = role;
    if (siteId === "ChatGLM") row.className = user ? "message--user" : "message--assistant";
    if (siteId === "HunYuan")
      row.className = user ? "agent-chat__bubble--user" : "agent-chat__list__item--ai";
    if (siteId === "DeepSeek") {
      row.dataset.virtualListItemKey = String(document.querySelector("main").children.length);
      if (user) row.className = "ds-user-message";
    }
    const content = document.createElement(code ? "pre" : "span");
    content.dataset.testContent = "";
    if (siteId === "Gemini") {
      row.innerHTML = user
        ? '<user-query><user-query-content><div class="query-text"><h5 class="cdk-visually-hidden">你说</h5></div></user-query-content></user-query>'
        : '<model-response><response-container><div class="presented-response-container"><thinking-overlay>中间过程</thinking-overlay><h6 class="cdk-visually-hidden">Gemini 说</h6><model-response-content><message-content><div class="markdown markdown-main-panel"></div></message-content></model-response-content></div></response-container><message-actions>重新生成</message-actions></model-response>';
      if (user) content.className = "query-text-line";
      const main = row.querySelector(user ? ".query-text" : ".markdown");
      if (code) main.innerHTML = '<div class="code-block-decoration">text 复制代码</div>';
      main.append(content);
    } else if (siteId === "HunYuan" && !user) {
      row.innerHTML =
        '<div class="agent-chat__bubble--ai"><div class="agent-chat__conv--ai__speech_show"><div class="hyc-common-markdown"></div></div></div>';
      row.querySelector(".hyc-common-markdown").append(content);
    } else {
      if (!user && siteId === "DeepSeek") content.className = "ds-assistant-message-main-content";
      if (!user && siteId === "ChatGPT") content.className = "markdown";
      row.append(content);
    }
    content.textContent = text;
    if (filename) {
      const pill = document.createElement("div");
      pill.dataset.attachment = "";
      pill.dataset.status = "ready";
      pill.textContent = filename;
      row.append(pill);
    }
    document.querySelector("main").append(row);
    return row;
  }
  for (const [role, text, name] of history) message(role, text, false, name);

  const add = form.querySelector('[data-new-input-control="add-tools-trigger"]');
  if (add)
    add.onclick = () => {
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      menu.innerHTML =
        '<button role="menuitem">联网搜索</button><button role="menuitem">上传图片</button><button role="menuitem">Local Files</button>';
      menu.onclick = (event) => {
        if (event.target.closest("button") !== menu.lastElementChild)
          throw Error("元宝误选了非文档入口");
        menu.remove();
        setTimeout(() => {
          const input = document.createElement("input");
          input.type = "file";
          input.hidden = true;
          input.accept = ".txt,.doc,.pdf";
          input.dataset.document = "";
          document.body.append(input);
          input.click();
        }, 75);
      };
      document.body.append(menu);
    };

  document.addEventListener("change", ({ target }) => {
    if (target.type !== "file") return;
    if (!target.hasAttribute("data-document") || target.files.length !== 1)
      throw Error("选错文档控件或文件数不正确");
    if (attachment) throw Error("同一条消息重复上传");
    form.dataset.uploads = String(++uploadCount);
    const file = target.files[0];
    const card = document.createElement("div");
    if (!file?.name.endsWith(".txt")) throw Error("材料不是 TXT");
    const timedReview = verifyParallel && file.name.startsWith("review-");
    if (timedReview) void window.mockUploadObserved("change", session);
    if (rejectFirst && uploadCount === 1) form.dataset.rejected = file.name;
    if (rejectFirst && uploadCount === 2) {
      if (!form.dataset.removed || file.name === form.dataset.rejected)
        throw Error("重试未清理旧卡片或复用了旧附件");
      form.dataset.replacement = file.name;
    }
    if (siteId === "ChatGLM") {
      // 无 data-status，文件名与类型分开显示。移除图标默认不可见，发送按钮处理完成后恢复。
      card.className = "upload-card";
      card.innerHTML =
        '<div class="upload-card__icon"></div><div class="upload-card__info"><div class="upload-card__name"></div><div class="upload-card__meta">TXT</div><div class="upload-card__status">解析中</div></div><button type="button" class="upload-card__remove">移除</button>';
      card.querySelector(".upload-card__name").textContent = file.name.slice(0, -4).toLowerCase();
      card.querySelector("button").onclick = () => {
        throw Error("发送时误删了附件");
      };
      send.classList.add("send-button--disabled");
    } else {
      card.dataset.attachment = "";
      card.dataset.status = "uploading";
      card.textContent = file.name;
      send.setAttribute("aria-disabled", "true");
    }
    previews.append(card);
    attachment = { card, file, ready: false };
    setTimeout(
      () => {
        if (attachment?.file !== file) throw Error("确认上传之前提前提交了文件");
        if (rejectFirst && uploadCount === 1) {
          // 模拟平台拒收。失败卡片保留到用户通过评审面板明确要求重传。
          card.dataset.status = "failed";
          send.removeAttribute("aria-disabled");
          const remove = document.createElement("button");
          remove.type = "button";
          remove.setAttribute("aria-label", "Remove file");
          remove.textContent = "×";
          remove.onclick = () => {
            attachment = undefined;
            card.remove();
            target.value = "";
            form.dataset.removed = file.name;
          };
          card.append(remove);
          return;
        }
        attachment.ready = true;
        if (timedReview) void window.mockUploadObserved("ready", session);
        if (siteId === "ChatGLM") {
          card.querySelector(".upload-card__status").remove();
          send.classList.remove("send-button--disabled");
        } else {
          card.dataset.status = "ready";
          send.removeAttribute("aria-disabled");
        }
      },
      timedReview ? 1200 : 450,
    );
  });

  send.onclick = () => form.requestSubmit();
  box.onkeydown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    const prompt = box.value ?? box.innerText;
    const upload = attachment;
    if (upload && !upload.ready) throw Error("模拟站拒绝尚未就绪的附件");
    attachment = undefined;
    if (box.isContentEditable) box.replaceChildren();
    else box.value = "";
    upload?.card.remove();
    if (siteId === "HunYuan" && upload)
      document
        .querySelectorAll("[data-document]")
        .forEach((e) => e.removeAttribute("data-document"));
    message("user", prompt, false, upload?.file.name);
    const { reply, streaming } = await window.mockCouncilAnswer({
      session,
      prompt,
      name: upload?.file.name,
      body: await upload?.file.text(),
      type: upload?.file.type,
      ready: upload?.ready,
    });
    if (two && siteId === "ChatGLM" && !upload) {
      // 让另一站先稳定。智谱结束前不得上传评审材料或把半成品放进 TXT。
      const row = message("assistant", "未完成的回答，仍在生成。");
      row.dataset.streaming = "true";
      setTimeout(() => {
        row.querySelector("[data-test-content]").textContent = reply;
        delete row.dataset.streaming;
      }, 6100);
    } else if (reply !== undefined) {
      const row = message("assistant", reply, !!upload);
      if (streaming) row.dataset.streaming = "true";
    }
  };
}

const html = (id) => `<!DOCTYPE html>
<html lang="zh-CN" data-test-site="offline">
  <meta charset="utf-8">
  <style>
    form {position:fixed;bottom:12px;width:94%;background:white}
    textarea,#prompt-textarea,.ql-editor {width:90%;min-height:45px;white-space:pre-wrap}
    [role=menu] {position:fixed;left:6px;bottom:120px;background:white}
    button,#yuanbao-send-btn {min-width:35px;height:38px}
    pre {white-space:pre-wrap}
    rich-textarea,input-area-v2 {display:block}
    .hidden-uploader {display:none}
    .upload-card__remove {opacity:0}
  </style>
  <body>
    <main></main><form>${editors[id]}</form>
    ${id === "ChatGPT" ? '<input type="file" hidden multiple id="upload-files" data-document>' : ""}
    <script>(${mockChat.toString()})(${JSON.stringify(history)},${JSON.stringify(id)},${two},${retryUpload && id === "Gemini"},${verifyParallel})</script>
  </body>
</html>`;

// 用文件的实际内容独立恢复匿名编号和校验码，不引用扩展内部的映射或期望分数。
function inspectPacket({ name, body, ready, type, prompt }) {
  assert.equal(ready, true);
  assert.equal(type, "text/plain");
  assert.match(prompt, /TXT/);
  const [, kind, token] = /^COUNCIL (REVIEW|FINAL) ([A-F0-9]{12})\n/.exec(body) ?? [];
  assert.ok(token);
  assert.equal(name, `${kind.toLowerCase()}-${token}.txt`);
  assert.ok(!tokens.has(token), "同一个任务被重复投递");
  tokens.add(token);
  assert.ok(body.includes(`QUESTION\n${question}\nEND QUESTION ${token}`));
  assert.ok(body.endsWith("END MATERIAL " + token));
  assert.doesNotMatch(
    body,
    /DeepSeek|ChatGPT|Gemini|智谱|元宝|HunYuan|ChatGLM|https?:\/\/|早期问题|早期回答|history-\d+\.txt|未完成的回答/i,
  );
  const entries = [...body.matchAll(/^ANSWER ([A-Z]\d)\n([\s\S]*?)\nCHECK \1 ([0-9A-F]{12})$/gm)];
  assert.equal(entries.length, count);
  const ranked = candidates.map(({ answer }) => {
    const match = entries.find(([, , text]) => text.trim() === answer);
    assert.ok(match, "TXT 缺少本轮完整原答");
    return { code: match[1], checksum: match[3] };
  });
  assert.equal(new Set(ranked.map((entry) => entry.code)).size, count);
  if (kind === "FINAL") {
    const order = ranked.map(({ code }) => code).join(" ");
    assert.equal(body.match(/^BALLOT /gm)?.length, voters);
    assert.equal(body.match(/^RANK .+$/gm)?.length, voters);
    assert.ok(body.match(/^RANK .+$/gm).every((row) => row === "RANK " + order));
    for (const [index, { code }] of ranked.entries()) {
      const score = voters * (count - index);
      const peers = validVoters.filter((voter) => voter !== candidates[index]);
      const peerAverage =
        peers.reduce((sum, voter) => {
          const peerOrder = candidates.filter((candidate) => candidate !== voter);
          return sum + peerOrder.length - peerOrder.indexOf(candidates[index]);
        }, 0) / peers.length;
      assert.ok(body.includes(`SCORE ${code} ${score} ${peerAverage}\n`));
      assert.equal(body.split(`COMMENT ${code} 点评第${index + 1}份回答。`).length - 1, voters);
    }
  }
  return { kind, token, ranked };
}

function packetReply(site, payload) {
  const { kind, token, ranked } = inspectPacket(payload);
  assert.ok(candidates.includes(site), "未完成回答的平台参加了评审");
  assert.ok(
    !requests.some((job) => job.kind === kind && job.id === site.id),
    "同一平台在本阶段重复提交",
  );
  if (kind === "FINAL") {
    if (manual) assert.equal(manualConfirmed, true, "手动模式未确认就发送了整合请求");
    assert.equal(site, candidates[0], "未由优胜者整合");
    assert.equal(requests.length, count, "未收齐回执就发起整合");
  }
  requests.push({ kind, id: site.id });
  if (kind === "REVIEW")
    return [
      "REVIEW " + token,
      "RANK " + ranked.map((entry) => entry.code).join(" "),
      ...ranked.map(
        ({ code, checksum }, index) => `COMMENT ${code} ${checksum} 点评第${index + 1}份回答。`,
      ),
      "SYNTHESIS",
      site.id === winner ? finalText : "其他模型的整合稿 " + site.id,
      "END REVIEW " + token,
    ].join("\n");
  return [
    "FINAL " + token,
    "COVER " + ranked.map(({ code, checksum }) => code + ":" + checksum).join(" "),
    finalText,
    "END FINAL " + token,
  ].join("\n\n");
}

function answer({ frame }, payload) {
  const chat = originalChats.get(frame);
  assert.ok(chat, "提问或评审使用了新页面");
  assert.equal(payload.session, chat.session, "原会话被重载或替换");
  const { site, log } = chat;
  let reply,
    streaming = false;
  if (payload.name) {
    assert.ok(log.some(([role, text]) => role === "user" && text === question));
    reply = packetReply(site, payload);
    if (early && payload.name.startsWith("review") && !candidates.slice(0, voters).includes(site)) {
      reply = "模拟评审中，尚未生成完整回执。";
      streaming = true;
    }
    if ((importCase || rankTimeout) && site.id === "Gemini" && payload.name.startsWith("review")) {
      manualReplies.set(site.id, reply);
      reply = "INCOMPLETE " + payload.name.slice(7, -4);
    }
  } else {
    assert.equal(payload.prompt, question, "不允许未带附件发送评审指令");
    assert.equal(log.length, history.length, "原提问被重复发送");
    if (candidates.includes(site)) reply = site.answer;
    else if (site.id === "ChatGPT") {
      streaming = true;
      reply = "未完成的回答，仍在生成。";
    }
  }
  log.push(["user", payload.prompt, payload.name ?? ""]);
  if (reply !== undefined) log.push(["assistant", reply, ""]);
  return { reply, streaming };
}

async function verifyHistory(page) {
  assert.equal(await page.locator("iframe").count(), sites.size);
  for (const [frame, { session, log, site }] of originalChats) {
    assert.equal(await frame.locator("html").getAttribute("data-session"), session);
    const rows = await frame
      .locator("main > [data-test-role]")
      .evaluateAll((nodes) =>
        nodes.map((row) => [
          row.dataset.testRole,
          row.querySelector("[data-test-content]").textContent,
          row.querySelector("[data-attachment]")?.textContent ?? "",
        ]),
      );
    assert.ok(
      JSON.stringify(rows) === JSON.stringify(log),
      site.id + " 的消息历史发生了变化或缺少回执",
    );
    const refused =
      retryUpload &&
      site.id === "Gemini" &&
      (await frame.locator("form[data-rejected]").count()) > 0;
    assert.equal(
      Number((await frame.locator("form").getAttribute("data-uploads")) ?? 0),
      requests.filter((job) => job.id === site.id).length + Number(refused),
      site.id + " 上传次数与提交次数不符",
    );
    if (site.id === "Gemini")
      assert.equal(await frame.locator(".ql-clipboard").textContent(), "勿改");
  }
}
async function run(page, hubUrl, failed) {
  await page.goto(hubUrl + (two ? "?platforms=ChatGLM,DeepSeek" : ""));
  for (const [host, site] of sites) {
    const root = page
      .frameLocator(`iframe[data-instance-id][src^="https://${host}/"]`)
      .locator('html[data-test-site="offline"]');
    await root.locator("textarea,#prompt-textarea,.ql-editor").waitFor({ state: "attached" });
    // 登录探测也可能短暂打开同源子帧。只绑定工作区中这个实际 iframe，避免误选探测页。
    const iframe = await page
      .locator(`iframe[data-instance-id][src^="https://${host}/"]`)
      .elementHandle();
    const frame = await iframe.contentFrame();
    assert.ok(frame, site.id + " 原页面未挂载");
    const session = await root.getAttribute("data-session");
    assert.ok(session);
    originalChats.set(frame, { site, session, log: [...history] });
  }
  await verifyHistory(page);
  // 也捕获创建后随即关闭的评审 iframe 和原页面重载。
  let inReview = true;
  for (const event of ["frameattached", "framedetached", "framenavigated"]) {
    page.on(event, () => {
      if (inReview) failed.reject(Error("评审时意外发生 " + event));
    });
  }
  page.context().on("page", () => failed.reject(Error("评审时打开了新页面")));
  const toggle = page.locator(".auto-review");
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-pressed"), "false", "默认应保持手动");
  if (!manual) {
    await toggle.click();
    await page.locator(".auto-review[aria-pressed=true]").waitFor();
  }
  if (timeoutCase || rankTimeout) {
    const name = timeoutCase ? "initial" : "rank";
    await page.locator(".timeout-trigger").click();
    await page.locator(`.timeout-menu input[name="${name}"]`).fill("3");
    await page.locator(".timeout-save").click();
    await page.waitForFunction(
      async (key) =>
        (await chrome.storage.local.get("options")).options?.councilTimesV2?.[key] === 3,
      name,
    );
  }
  // 在整个流程中记录实际可见的计时器，防止手动模式在某个短暂阶段误显示。
  const counters = new Set();
  await page.exposeFunction("recordMockClock", (stage) => counters.add(stage));
  await page.evaluate(() => {
    const panel = document.querySelector(".review-desk");
    const seen = new Set();
    const sample = () => {
      for (const node of panel.querySelectorAll(".timeout-trigger, .countdown, .wait-more")) {
        if (!node.getClientRects().length || getComputedStyle(node).visibility === "hidden")
          continue;
        const job = node.closest(".council-job");
        const stage = job
          ? "job-" + job.dataset.kind
          : (node.closest(".remaining")?.dataset.action ?? "controls");
        if (!seen.has(stage)) {
          seen.add(stage);
          void window.recordMockClock(stage);
        }
      }
    };
    new MutationObserver(sample).observe(panel, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    sample();
  });
  const composer = page.locator(".composer textarea:visible");
  await composer.fill(question);
  await composer.press("Enter");
  if (two) {
    await page
      .frameLocator('iframe[data-chat-app-id="ChatGLM"]')
      .locator('[data-streaming="true"]')
      .waitFor();
    await page.locator('.queue-answer[data-app-id="DeepSeek"][data-state="ready"]').waitFor();
    assert.equal(
      await page.locator(".setup-actions .countdown:visible").count(),
      0,
      "仅一份初答就开始了倒计时",
    );
  }
  await Promise.all(
    [...originalChats].map(async ([frame, { site }]) => {
      await frame.locator("[data-test-role=user]").last().filter({ hasText: question }).waitFor();
      if (candidates.includes(site)) {
        await frame
          .locator("[data-test-role=assistant]")
          .last()
          .filter({ hasText: site.answer.slice(0, 8) })
          .waitFor();
      }
    }),
  );
  if (two) {
    assert.deepEqual(requests, [], "智谱初答未结束就开始了评审");
    await verifyHistory(page);
  }
  if (manual || partial) {
    assert.equal(await page.locator("#council-question").textContent(), question);
    if (manual) {
      await page.locator(".question-toggle").click();
      await page.locator(".question-toggle").click();
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.locator(".queue-heading .ant-btn").click();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), question);
    }
    assert.equal(await page.locator("#council-question").evaluate((node) => node.tagName), "P");
    if (partial)
      await page
        .frameLocator('iframe[data-instance-id][src^="https://chatgpt.com/"]')
        .locator("[data-streaming=true]")
        .waitFor();
    const start = page.locator(".council-start:enabled");
    await start.waitFor({ timeout: 18000 });
    // 手动模式给最后一份回答留下三个稳定采样周期，确保不会悄悄启动。
    if (manual) {
      await page.waitForFunction(
        (count) => document.querySelectorAll('.queue-answer[data-state="ready"]').length === count,
        count,
      );
      await page.waitForTimeout(4200);
      assert.equal(counters.size, 0);
    }
    assert.deepEqual(requests, [], "尚未点击开始却已发起评审");
    await verifyHistory(page);
    if (partial) {
      const clock = page.locator('.setup-actions .remaining[data-action="review"] .countdown');
      await clock.waitFor();
      const before = Number(await clock.textContent());
      if (timeoutCase) assert.ok(before > 0 && before <= 3);
      if (!timeoutCase) {
        assert.ok(before > 290 && before <= 300, "初答等待时限应为 300 秒");
        await page.locator(".setup-actions .wait-more").click();
        await page.waitForFunction(
          (before) =>
            Number(
              document.querySelector('.setup-actions .remaining[data-action="review"] .countdown')
                ?.textContent,
            ) >=
            before + 296,
          before,
        );
      }
    }
    if (!timeoutCase) await start.click();
  }
  if (manual) {
    await page.waitForFunction(
      (count) => document.querySelectorAll('.council-job[data-stage="valid"]').length === count,
      count,
      { timeout: 35000 },
    );
    await page.locator(".council-final").waitFor();
    assert.equal(await page.locator(".confirm-final").count(), 0);
    assert.equal(requests.length, count);
  }
  if (retryUpload) {
    const row = page.locator(
      '.job-entry:has(.council-job[data-app-id="Gemini"][data-stage="failed"])',
    );
    const retry = row.locator(".retry-upload");
    await retry.waitFor({ timeout: 35000 });
    await row.locator(".manual-output").waitFor();
    assert.equal(await row.locator(".manual-steps,.read-output").count(), 0);
    const [gemini] = [...originalChats].find(([, chat]) => chat.site.id === "Gemini");
    const form = gemini.locator('html[data-test-site="offline"] form');
    const rejected = await form.getAttribute("data-rejected");
    assert.match(rejected, /^review-[A-F0-9]{12}\.txt$/);
    assert.equal(await form.getAttribute("data-uploads"), "1");
    assert.equal(
      requests.some((job) => job.id === "Gemini"),
      false,
    );
    await retry.click();
    await page
      .locator('.council-job[data-app-id="Gemini"][data-stage="valid"]')
      .first()
      .waitFor({ timeout: 35000 });
    const replacement = await form.getAttribute("data-replacement");
    assert.match(replacement, /^review-[A-F0-9]{12}\.txt$/);
    assert.notEqual(replacement, rejected);
    assert.equal(await form.getAttribute("data-removed"), rejected);
    assert.equal(requests.filter((job) => job.id === "Gemini" && job.kind === "REVIEW").length, 1);
  }
  if (early) {
    await page.locator(".council-phase").filter({ hasText: "2/5" }).waitFor({ timeout: 30000 });
    await page.locator(".council-job[data-stage=waiting]").nth(2).waitFor({ timeout: 30000 });
    assert.equal(requests.length, 5);
    assert.equal(await page.locator(".confirm-final").getAttribute("data-app-id"), winner);
    await page.locator(".confirm-final").click();
  }
  if (rankTimeout || importCase) {
    const clock = page.locator('.council-actions .remaining[data-action="rank"] .countdown');
    await clock.waitFor({ timeout: 35000 });
    const seconds = Number(await clock.textContent());
    assert.ok(rankTimeout ? seconds > 0 && seconds <= 3 : seconds > 290 && seconds <= 300);
    assert.equal(requests.filter((job) => job.kind === "FINAL").length, 0);
  }
  if (importCase) {
    const failed = page.locator('.council-job[data-app-id="Gemini"][data-stage="failed"]');
    await failed.waitFor({ timeout: 35000 });
    const recovery = page.locator('.job-entry:has(.council-job[data-app-id="Gemini"][data-stage="failed"])');
    await recovery.locator(".retry-upload:visible").waitFor();
    const field = recovery.locator(".manual-output");
    await field.fill("错误轮次");
    await recovery.locator(".submit-output").click();
    await recovery.locator("[role=alert]").waitFor();
    assert.equal(await field.inputValue(), "错误轮次");
    await field.fill(manualReplies.get("Gemini"));
    await recovery.locator(".submit-output").click();
    await page.locator('.council-job[data-app-id="Gemini"][data-stage="valid"]').waitFor();
    await page.locator(".council-phase").filter({ hasText: "5/5" }).waitFor();
    if (await page.locator(".confirm-final").isVisible())
      await page.locator(".confirm-final").click();
  }
  const final = page.locator(".council-final pre").filter({ hasText: finalText });
  await final.waitFor({ timeout: 65000 });
  assert.equal(await final.textContent(), finalText);
  const gap = await page.locator(".council-final").evaluate((card) =>
    card.getBoundingClientRect().top - card.parentElement.getBoundingClientRect().top);
  assert.ok(gap >= 0 && gap <= 16, "结果标题位置 " + gap);
  assert.equal(await page.locator(".review-desk .report-materials").count(), 0);
  assert.equal(
    await page
      .locator(".review-desk")
      .getByText(/^(原问题与回答|重新准备|新对话|返回编辑初答|保存结果)$/)
      .count(),
    0,
  );
  await page
    .locator(".council-final")
    .getByRole("button", { name: /复\s*制/ })
    .waitFor();
  if (manual) assert.deepEqual([...counters], [], "手动流程出现了计时器或超时设置");
  else {
    assert.ok(counters.has("job-review"), "自动互评时未显示等待时限");
    assert.ok(!counters.has("job-final"), "自动整合时未显示等待时限");
    if (!early && !retryUpload) assert.equal(counters.has("rank"), importCase || rankTimeout);
  }
  const sections = await page
    .locator(".council-scroll > .report-card")
    .evaluateAll((nodes) => nodes.map((node) => node.className));
  assert.equal(sections.length, 3);
  for (const [i, key] of [
    "vote-list",
    "council-standings",
    "council-final",
  ].entries())
    assert.ok(sections[i].includes(key));
  const reviews = requests.filter((job) => job.kind === "REVIEW").map((job) => job.id);
  const finals = requests.filter((job) => job.kind === "FINAL").map((job) => job.id);
  assert.deepEqual(reviews.sort(), candidates.map((site) => site.id).sort());
  assert.deepEqual(finals, []);
  if (verifyParallel) {
    // 从模拟网页的真实 change 事件到卡片显示就绪之间，至少另一站也已开始接收文件。
    const changes = uploadEvents.filter((event) => event.kind === "change");
    assert.deepEqual(changes.map((event) => event.id).sort(), reviews);
    const first = changes[0].id;
    const readyAt = uploadEvents.findIndex((event) => event.kind === "ready" && event.id === first);
    assert.ok(readyAt > 0, "未观测到首站上传完成");
    const started = uploadEvents.slice(0, readyAt).filter((event) => event.kind === "change");
    const concurrent = new Set(started.map((event) => event.id));
    assert.ok(concurrent.size >= 2, "评审附件仍串行上传：" + JSON.stringify(uploadEvents));
    console.log("通过，首个文件就绪前已有 " + concurrent.size + " 站开始上传评审材料。");
  }
  if (two) {
    assert.deepEqual(reviews, ["ChatGLM", "DeepSeek"]);
    assert.deepEqual(finals, []);
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  }
  assert.equal(tokens.size, count);
  assert.equal(await page.locator(".council-score").count(), count);
  for (const [index, { id }] of candidates.entries()) {
    const score = page.locator(`.council-score[data-app-id="${id}"] [data-total]`);
    assert.equal(await score.getAttribute("data-total"), String(voters * (count - index)));
    assert.ok(
      (await page
        .locator(
          `.council-job[data-kind="review"][data-app-id="${id}"][data-stage=${validVoters.includes(candidates[index]) ? "valid" : "failed"}]`,
        )
        .count()) > 0,
      "未通过验票 " + id,
    );
  }
  assert.equal(await page.locator('.council-job[data-stage="failed"]').count(), count - voters);
  await verifyHistory(page);
  if (!manual && !partial && !two) {
    inReview = false;
    await page.locator(".conversation-trigger").click();
    const original = page.locator(".conversation-picker .workspace-select").first();
    const title = await original.getAttribute("aria-label");
    const before = requests.length;
    await page.locator(".workspace-new-chat").click();
    await page.locator(".conversation-picker").waitFor({ state: "hidden" });
    await page.locator(".conversation-trigger").click();
    await page.locator(".workspace-select").nth(1).waitFor();
    await page.locator('.workspace-select[aria-label="' + title + '"]').click();
    await page.locator(".conversation-picker").waitFor({ state: "hidden" });
    await final.waitFor();
    assert.equal(requests.length, before, "切回已完成对话时不应重复发起评审");
  }
  console.log(
    "通过",
    (early
      ? "收齐两票后提前整合"
      : importCase
        ? "补交互评"
        : timeoutCase
          ? "初答倒计时到期"
          : rankTimeout
            ? "排名倒计时到期"
            : mode) +
      "，原会话提问 " +
      sites.size +
      " 次，评审 " +
      reviews.join("、") +
      "，整合 " +
      winner +
      "，TXT 内容、校验码、计分、回执、历史记录和上传次数均正确。",
  );
}

const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  headless: true,
  locale: "zh-CN",
  viewport: { width: 1580, height: 960 },
  args: [
    "--disable-extensions-except=" + root,
    "--load-extension=" + root,
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--no-proxy-server",
    "--disable-background-networking",
  ],
});
context.setDefaultTimeout(18000);
try {
  // 新建临时配置，DNS 与代理禁用。只有五个本地拦截的页面可以加载，绝不访问真实平台。
  await context.route(/^https?:/, (route) => {
    const request = route.request();
    const site = sites.get(new URL(request.url()).hostname);
    return request.resourceType() === "document" && request.method() === "GET" && site
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html(site.id) })
      : route.abort();
  });
  // 仅为离线模拟页设置无效占位值，满足扩展加载前的站点状态检查。
  await context.addCookies(
    ["chatglm_token", "chatglm_refresh_token"].map((name) => ({
      name,
      value: "offline-test-only",
      url: "https://chatglm.cn/",
      sameSite: "None",
      secure: true,
    })),
  );
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  const failed = Promise.withResolvers();
  context.on("weberror", (event) => failed.reject(event.error()));
  if (verifyParallel) {
    await page.exposeBinding("mockUploadObserved", ({ frame }, kind, session) => {
      const chat = originalChats.get(frame);
      if (!chat || chat.session !== session) {
        failed.reject(new Error("上传事件不属于已确认的原会话"));
        return;
      }
      uploadEvents.push({ id: chat.site.id, kind });
    });
  }
  await page.exposeBinding("mockCouncilAnswer", (source, payload) => {
    try {
      return answer(source, payload);
    } catch (error) {
      failed.reject(error);
      throw error;
    }
  });
  try {
    await Promise.race([
      run(page, new URL("/chatHub.html", worker.url()).href, failed),
      failed.promise,
    ]);
  } catch (error) {
    console.error(mode, "模拟请求", requests);
    console.error(
      (
        await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => "")
      ).slice(0, 2400),
    );
    throw error;
  }
} finally {
  await context.close();
}
