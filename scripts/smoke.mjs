import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const root = path.resolve(process.env.SCH_EXTENSION_DIR || "dist/chrome");
const manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.ok(manifest.background?.service_worker, "需要已构建的 Chromium 扩展目录");

// 测试的预期列表独立于产品配置，避免误把配置中的第六站也当成正确结果。
const sites = {
  ChatGPT: "https://chatgpt.com/",
  Gemini: "https://gemini.google.com/app",
  HunYuan: "https://yuanbao.tencent.com/",
  ChatGLM: "https://chatglm.cn/",
  DeepSeek: "https://chat.deepseek.com/",
};
const ids = Object.keys(sites);
const origins = Object.values(sites).map((url) => new URL(url).origin);
const prompt = "离线回归测试 · hello";
const activePane = '.platform-pane[data-active="true"][data-instance-id]';

// 每次重载会产生不同的页面标识。模拟提问只改变 DOM 和当前历史记录，不向站点发送请求。
const mockPage = `<!doctype html>
<html lang="zh-CN" data-test-site="offline">
  <meta charset="utf-8">
  <body>
    <form style="display:flex;position:fixed;bottom:20px;width:95%">
      <textarea aria-label="Chat message" placeholder="输入消息" style="width:84%;height:50px"></textarea>
      <button type="submit" aria-label="Send message">发送</button>
    </form>
    <main></main>
    <script>
      document.documentElement.dataset.session = crypto.randomUUID();
      const form = document.querySelector("form");
      const box = form.querySelector("textarea");
      form.onsubmit = event => {
        event.preventDefault();
        for (const [role,text] of [["user",box.value],["assistant","模拟回答"]]) {
          const message = document.createElement("div");
          message.dataset.messageAuthorRole = role;
          message.textContent = text;
          document.querySelector("main").append(message);
        }
        history.replaceState(null, "", "/chat/offline-check?utm_source=mock");
        box.value = "";
      };
      box.onkeydown = event => {
        if (event.key === "Enter") {
          event.preventDefault();
          form.requestSubmit();
        }
      };
    </script>
  </body>
</html>`;

const pane = (page, id) =>
  page.locator(activePane).filter({ has: page.locator(`iframe[data-chat-app-id="${id}"]`) });
const frame = (page, id) => pane(page, id).frameLocator("iframe");
const offline = (page, id) => frame(page, id).locator('html[data-test-site="offline"]');
async function sessions(page, platforms = ids) {
  const pairs = await Promise.all(
    platforms.map(async (id) => {
      const doc = offline(page, id);
      await doc.locator("textarea").waitFor();
      const session = await doc.getAttribute("data-session");
      assert.ok(session);
      assert.equal(await doc.evaluate(() => location.origin), new URL(sites[id]).origin);
      return [id, session];
    }),
  );
  assert.equal(new Set(pairs.map(([, session]) => session)).size, platforms.length);
  return Object.fromEntries(pairs);
}

async function verifyPanels(page, expected) {
  const controls = page.locator(activePane);
  await page.waitForFunction(
    ({ selector, count }) => document.querySelectorAll(selector + " iframe").length === count,
    { selector: activePane, count: expected.length },
  );
  const visibleIds = await controls
    .locator("iframe")
    .evaluateAll((nodes) => nodes.map((n) => n.dataset.chatAppId));
  assert.deepEqual(visibleIds.sort(), [...expected].sort());
  for (const id of expected) {
    const panel = pane(page, id);
    await panel.locator("button.refresh-pane").waitFor();
    await panel.locator("button.close-pane").waitFor();
    assert.equal(
      await panel.locator("header button:visible").count(),
      2,
      id + " 应只有刷新和关闭操作",
    );
  }
}

// 等待动画和布局测量完成。除了每行的数量，也检查同一行的宽度、对齐及重叠。
async function verifyColumns(page, columns, count = ids.length) {
  await page.waitForFunction(
    ({ selector, columns, count }) => {
      const rects = [...document.querySelectorAll(selector)].map((el) =>
        el.getBoundingClientRect(),
      );
      if (rects.length !== count || rects.some((rect) => !rect.width || !rect.height)) return false;
      rects.sort((a, b) => a.top - b.top);
      const rows = [];
      for (const rect of rects) {
        if (!rows.length || Math.abs(rows.at(-1)[0].top - rect.top) > 2) rows.push([]);
        rows.at(-1).push(rect);
      }
      if (rows.length !== Math.ceil(count / columns)) return false;
      return rows.every((row, i) => {
        row.sort((a, b) => a.left - b.left);
        return (
          row.length === Math.min(columns, count - i * columns) &&
          (!i || row[0].top >= rows[i - 1][0].bottom - 2) &&
          Math.abs(row[0].left - rows[0][0].left) < 3 &&
          row.every(
            (rect, j) =>
              Math.abs(rect.width - row[0].width) < 3 && (!j || rect.left >= row[j - 1].right - 2),
          )
        );
      });
    },
    { selector: activePane, columns, count },
  );
}

// CSS 缩放后可见画面仍要填满原容器。只检查菜单数字无法发现宽高补偿失效。
async function verifyZoom(page, base, deepseek = base) {
  await page.waitForFunction(
    ({ selector, base, deepseek, count }) => {
      const frames = [...document.querySelectorAll(selector + " iframe")];
      return (
        frames.length === count &&
        frames.every((frame) => {
          const factor = frame.dataset.chatAppId === "DeepSeek" ? deepseek : base;
          const matrix = new DOMMatrixReadOnly(getComputedStyle(frame).transform);
          const target = frame.parentElement.getBoundingClientRect();
          const actual = frame.getBoundingClientRect();
          return (
            target.width > 0 &&
            target.height > 0 &&
            Math.abs(matrix.a - factor) < 0.001 &&
            Math.abs(matrix.d - factor) < 0.001 &&
            ["top", "left", "right", "bottom"].every(
              (key) => Math.abs(target[key] - actual[key]) < 2,
            )
          );
        })
      );
    },
    { selector: activePane, base, deepseek, count: ids.length },
  );
}

async function openConversationPicker(page, expected) {
  const trigger = page.locator(".bar-controls .conversation-trigger");
  const list = page.locator(".conversation-picker:visible");
  await trigger.click();
  await list.waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  if (expected) {
    await list
      .locator(`.workspace-select[aria-current="page"][aria-label="${expected}"]`)
      .waitFor();
  }
  return list;
}

async function verifyConversations(page) {
  const first = await sessions(page);
  const picker = await openConversationPicker(page, "新对话");
  await picker.locator(".workspace-new-chat").click();
  await picker.waitFor({ state: "hidden" });
  await openConversationPicker(page, "新对话 (2)");
  assert.equal(await picker.locator(".workspace-item").count(), 2);
  const second = await sessions(page);
  for (const id of ids) {
    assert.notEqual(second[id], first[id], id + " 错误复用了上一段对话");
    assert.equal(
      await offline(page, id).evaluate(() => location.pathname),
      new URL(sites[id]).pathname,
    );
  }
  const action = async (label) => {
    await picker.locator(".workspace-item.is-selected .workspace-item-actions").click();
    await page.getByRole("menuitem", { name: label }).click();
    await picker.waitFor({ state: "hidden" });
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    return dialog;
  };
  const rename = await action("重命名");
  await rename.getByRole("textbox").fill("本地对话");
  await rename.getByRole("button", { name: /保\s*存/ }).click();
  await rename.waitFor({ state: "hidden" });
  await openConversationPicker(page, "本地对话");
  await picker.locator('.workspace-select[aria-label="新对话"]').click();
  await picker.waitFor({ state: "hidden" });
  await openConversationPicker(page, "新对话");
  assert.deepEqual(await sessions(page), first);
  await picker.locator('.workspace-select[aria-label="本地对话"]').click();
  await picker.waitFor({ state: "hidden" });
  await openConversationPicker(page, "本地对话");
  assert.deepEqual(await sessions(page), second);
  const remove = await action("删除");
  await remove.getByRole("button", { name: /删\s*除/ }).click();
  await remove.waitFor({ state: "hidden" });
  await openConversationPicker(page, "新对话");
  assert.equal(await picker.locator(".workspace-item").count(), 1);
  await page.locator(".conversation-trigger").click();
  await picker.waitFor({ state: "hidden" });
  assert.deepEqual(await sessions(page), first);
  console.log("通过：底栏对话菜单可新建、重命名、切换与删除，切回后五个网页保持原状");
}

async function verifyPanelActions(page) {
  const first = await sessions(page);
  const rest = ids.filter((id) => id !== "ChatGPT");
  await pane(page, "ChatGPT").locator(".close-pane").click();
  await verifyPanels(page, rest);
  await verifyColumns(page, 2, 4);
  const add = page.locator(".add-window:visible");
  assert.equal(await add.count(), 1);
  await add.click();
  const restore = page.locator('button[data-add-platform="ChatGPT"]:visible');
  await restore.waitFor();
  const choices = await page
    .locator("button[data-add-platform]:visible")
    .evaluateAll((nodes) => nodes.map((n) => n.dataset.addPlatform));
  assert.deepEqual(choices, ids, "添加入口仅显示当前五站");
  assert.equal(await page.locator("button[data-add-platform]:visible:enabled").count(), 1);
  await restore.click();
  await verifyPanels(page, ids);
  const restored = await sessions(page);
  assert.notEqual(restored.ChatGPT, first.ChatGPT);
  for (const id of rest) assert.equal(restored[id], first[id], id + " 被其他窗口的增删重载");
  await pane(page, "ChatGPT").locator(".refresh-pane").click();
  await frame(page, "ChatGPT")
    .locator(`html[data-test-site=offline]:not([data-session="${restored.ChatGPT}"])`)
    .waitFor();
  const refreshed = await sessions(page);
  for (const id of rest) assert.equal(refreshed[id], restored[id], id + " 被其他窗口的刷新重载");
  assert.equal(await page.locator(".add-window:visible").count(), 1);
  for (const id of ids) {
    const panel = pane(page, id);
    await panel.locator(".close-pane").click();
    await panel.waitFor({ state: "detached" });
  }
  await page.locator(".no-panes:visible").waitFor();
  await page.reload();
  await page.locator(".no-panes:visible").waitFor();
  assert.equal(await page.locator(activePane).count(), 0);
  assert.ok(await page.locator(".composer-submit").isDisabled());
  await add.click();
  await page.locator('button[data-add-platform="DeepSeek"]:visible').click();
  await verifyPanels(page, ["DeepSeek"]);
  await sessions(page, ["DeepSeek"]);
  console.log("通过：关闭、从唯一添加入口恢复、单独刷新，其他四站未重载");
  console.log("通过：关闭全部窗口后刷新保持空白，添加平台后恢复聊天");
}

async function verifyLegacy(page) {
  // 只在本次隔离测试目录里构造旧版记录。保留原数据，但不允许加载已取消的平台。
  await page.evaluate(async () => {
    const { options } = await chrome.storage.local.get("options");
    await chrome.storage.local.set({
      options: {
        ...options,
        sidebarCollapsed: false,
        sendBarPosition: "hidden",
        replySummaryJudge: "DeepSeek",
      },
      savedConversations: {
        revision: 1,
        deleted: [],
        records: [
          {
            id: "legacy",
            revision: 0,
            name: "旧版项目讨论",
            groups: [
              {
                id: "column1",
                weight: 1,
                activeEntryId: "item1",
                entries: [
                  {
                    id: "item1",
                    appId: "DeepSeek",
                    url: "https://chat.deepseek.com/chat/legacy",
                    title: "原会话",
                  },
                  {
                    id: "item2",
                    appId: "DouBao",
                    url: "https://www.doubao.com/chat/legacy",
                    title: "旧站点",
                  },
                ],
              },
            ],
          },
        ],
      },
    });
  });
  await page.reload();
  await page.locator(".composer textarea:visible").waitFor();
  const picker = await openConversationPicker(page);
  await picker.locator('.workspace-select[aria-label="旧版项目讨论"]').click();
  await page
    .frameLocator(`${activePane} iframe[src="https://chat.deepseek.com/chat/legacy"]`)
    .locator("html[data-test-site=offline]")
    .waitFor();
  await verifyPanels(page, ["DeepSeek"]);
  assert.equal(await page.locator('iframe[src*="doubao.com"]').count(), 0);
  assert.equal(
    await page.evaluate(
      async () =>
        (await chrome.storage.local.get("savedConversations")).savedConversations.records[0]
          .groups[0].entries.length,
    ),
    2,
  );
  console.log("通过：旧对话按五站范围恢复，不打开其他平台，不破坏旧记录");
}

async function run(page, hubUrl) {
  await page.goto(hubUrl);
  const controls = page.locator(".composer-bar .bar-controls");
  await controls.waitFor();
  assert.equal(await page.locator(".workspace-sidebar").count(), 0);
  for (const selector of [
    ".conversation-trigger",
    ".add-window",
    ".column-trigger",
    ".zoom-trigger",
  ]) {
    assert.equal(await controls.locator(selector + ":visible").count(), 1, selector);
  }
  assert.equal(
    await page.locator(".composer-bar :is(.auto-review,.review-trigger,.council-start)").count(),
    0,
  );
  const reread = page
    .locator(".queue-heading")
    .filter({ hasText: "有效回答" })
    .getByRole("button", { name: "重新读取回答" });
  await reread.waitFor();
  assert.equal(await reread.innerText(), "重新读取回答");
  assert.equal(
    await page.locator(".queue-heading").filter({ hasText: "本轮问题" }).locator("button").count(),
    0,
  );
  const auto = page.locator(".review-desk .auto-review:visible");
  await auto.waitFor();
  assert.equal(await page.locator(".review-desk h2").textContent(), "AI评审团");
  assert.equal(await page.evaluate(() => chrome.i18n.getMessage("extension_name")), "AI评审团");
  assert.match(await page.title(), /AI评审团$/);
  assert.equal(await auto.getAttribute("aria-pressed"), "false", "全新安装应保持手动模式");
  const stages = await page
    .locator(".phase-track > span")
    .evaluateAll((nodes) => nodes.map((n) => n.textContent.replace(/^[✓1-5]\s*/, "").trim()));
  assert.deepEqual(stages, ["初答", "互评与结果"]);
  const timeout = page.locator(".timeout-trigger");
  const menu = page.locator(".timeout-menu:visible");
  const manualOnly = async () => {
    assert.equal(await timeout.isVisible(), false);
    assert.equal(
      await page.locator(".review-desk :is(.countdown,.wait-more,[role=timer]):visible").count(),
      0,
    );
  };
  await manualOnly();
  const theme = page.locator(".review-desk header .theme-toggle");
  const rootTheme = (mode) =>
    page
      .locator('[data-theme="' + mode + '"]')
      .filter({ has: page.locator(".review-desk") })
      .first();
  const setTheme = async (mode) => {
    await theme.click();
    await rootTheme(mode).waitFor();
    await page.waitForFunction(
      async (mode) => (await chrome.storage.local.get("options")).options?.themeMode === mode,
      mode,
    );
  };
  await rootTheme("light").waitFor();
  const beforeTheme = await sessions(page);
  await setTheme("dark");
  assert.deepEqual(await sessions(page), beforeTheme, "切换主题不应重新加载平台");
  await auto.click();
  await page.waitForFunction(
    async () => (await chrome.storage.local.get("options")).options?.councilMode === "auto",
  );
  const limits = { initial: 17, review: 27, rank: 37 };
  const field = (name) => menu.locator('input[name="' + name + '"]');
  await timeout.click();
  await menu.waitFor();
  assert.deepEqual(
    await menu.locator("input[name]").evaluateAll((inputs) => inputs.map((input) => input.name)),
    Object.keys(limits),
  );
  assert.equal(await field("initial").inputValue(), "300");
  assert.equal(await field("rank").inputValue(), "300");
  await field("initial").fill("0");
  assert.equal(await menu.locator(".timeout-save").isDisabled(), true);
  for (const [name, value] of Object.entries(limits)) await field(name).fill(String(value));
  await menu.locator(".timeout-save").click();
  await page.waitForFunction(async (expected) => {
    const times = (await chrome.storage.local.get("options")).options?.councilTimesV2;
    return Object.entries(expected).every(([name, value]) => times?.[name] === value);
  }, limits);
  await page.reload();
  await page.locator('.auto-review[aria-pressed="true"]').waitFor();
  await rootTheme("dark").waitFor();
  await timeout.click();
  for (const [name, value] of Object.entries(limits))
    assert.equal(await field(name).inputValue(), String(value));
  await timeout.click();
  await menu.waitFor({ state: "hidden" });
  await auto.click();
  await page.locator('.auto-review[aria-pressed="false"]').waitFor();
  await page.waitForFunction(
    async () => (await chrome.storage.local.get("options")).options?.councilMode === "manual",
  );
  await manualOnly();
  await setTheme("light");
  console.log("通过：默认手动、两个阶段名称、主题切换、自动模式三项时限及重载恢复");
  assert.equal(await page.locator(".add-window").count(), 1);
  for (const selector of [
    ".ant-tour",
    ".toolbar-pin-hint",
    ".council-mode-tab",
    ".summary-trigger",
    ".platform-search",
  ]) {
    assert.equal(await page.locator(selector + ":visible").count(), 0, selector + " 仍出现在页面");
  }
  for (const name of ["设置", "提示词库", "对比总结", "普通总结", "自定义平台", "优化提示词"]) {
    assert.equal(await page.getByRole("button", { name, exact: true }).count(), 0);
  }
  const scripts = await page.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  const main = scripts.find((item) => item.id === "main-content-script");
  assert.ok(main);
  assert.deepEqual(main.matches.map((match) => new URL(match).origin).sort(), [...origins].sort());

  await verifyPanels(page, ids);
  const initial = await sessions(page);
  assert.equal(await page.locator("iframe:visible").count(), 5);
  assert.deepEqual(
    await page
      .locator(activePane + " iframe")
      .evaluateAll((nodes) => nodes.map((el) => el.dataset.chatAppId)),
    ids,
  );
  const composer = page.locator(".composer textarea:visible");
  await page.locator(".composer-submit").waitFor();
  await page.locator(".review-desk .council-start").waitFor();
  await composer.fill(prompt);
  assert.equal(await composer.inputValue(), prompt);
  await composer.press("Enter");
  await Promise.all(
    ids.map(async (id) => {
      const messages = frame(page, id).locator('main [data-message-author-role="user"]');
      await messages.filter({ hasText: prompt }).waitFor();
      assert.deepEqual(await messages.allTextContents(), [prompt]);
    }),
  );
  console.log("通过：初始五站、唯一添加入口及精简工具栏，关闭自动评审后同步提问");

  const pickColumns = async (n) => {
    await page.locator(".column-trigger").click();
    const picker = page.locator(".column-picker:visible");
    assert.deepEqual(
      await picker.evaluate((el) =>
        [...el.querySelectorAll("button[data-columns]")]
          .map((n) => Number(n.dataset.columns))
          .sort(),
      ),
      [0, 1, 2, 3, 4, 5],
    );
    await picker.locator(`button[data-columns="${n}"]`).click();
    await picker.waitFor({ state: "hidden" });
    await verifyColumns(page, n);
  };
  await pickColumns(5);
  await pickColumns(2);
  await verifyZoom(page, 1);
  await page.locator(".zoom-trigger").click();
  const global = page.locator('.zoom-row[data-target="all"]:visible');
  const individual = page.locator('.zoom-row[data-app-id="DeepSeek"]:visible');
  await global.locator(".zoom-minus").click();
  await verifyZoom(page, 0.95);
  await individual.locator(".zoom-plus").click();
  await verifyZoom(page, 0.95, 1);
  await page.locator(".zoom-presets:visible button").filter({ hasText: "125%" }).click();
  await verifyZoom(page, 1.25);
  await page.locator(".zoom-presets:visible button").filter({ hasText: "100%" }).click();
  await verifyZoom(page, 1);
  await global.locator(".zoom-minus").click();
  await verifyZoom(page, 0.95);
  await individual.locator(".zoom-minus").click();
  await verifyZoom(page, 0.95, 0.9);
  await composer.click();
  assert.deepEqual(await sessions(page), initial, "布局或缩放不应重载页面");
  for (const id of ids)
    assert.deepEqual(
      await frame(page, id).locator('main [data-message-author-role="user"]').allTextContents(),
      [prompt],
    );
  console.log("通过：每行五列改两列、整体与单站缩放、比例预设，网页和首问保持原样");

  // 未打开对话菜单时也要保存单页应用更新后的地址。
  await page.waitForFunction(async () => {
    const { options } = await chrome.storage.local.get("options");
    const key = "conversationLinks:v1:" + options.activeLayoutPresetId;
    const links = (await chrome.storage.local.get(key))[key];
    return (
      links?.urls?.flat().filter((value) => value?.endsWith("/chat/offline-check")).length === 5
    );
  });
  await page.reload();
  await page.locator('.auto-review[aria-pressed="false"]').waitFor();
  await rootTheme("light").waitFor();
  await manualOnly();
  await verifyColumns(page, 2);
  await verifyZoom(page, 0.95, 0.9);
  await sessions(page);
  for (const id of ids)
    assert.equal(
      await offline(page, id).evaluate(() => location.pathname + location.search),
      "/chat/offline-check",
      id + " 恢复的对话地址与预期不符",
    );
  console.log("通过：刷新保留布局、缩放、自动评审偏好及五站对话链接");

  await verifyConversations(page);
  await verifyPanelActions(page);
  await page.setViewportSize({ width: 390, height: 790 });
  for (const selector of [
    ".composer-submit",
    ".review-desk .auto-review",
    ".review-desk .council-start",
    ".conversation-trigger",
    ".add-window",
  ]) {
    await page.locator(selector + ":visible").waitFor();
    assert.equal(await page.locator(selector + ":visible").count(), 1);
  }
  assert.equal(await controls.locator(".picker-label:visible").count(), 0);
  assert.equal(await controls.locator(".picker-trigger .anticon:visible").count(), 2);
  const compactMenu = await openConversationPicker(page);
  await compactMenu.locator(".workspace-new-chat").waitFor();
  await page.locator(".add-window").click();
  await compactMenu.waitFor({ state: "hidden" });
  await page.locator(".site-picker:visible").waitFor();
  await page.locator(".add-window").click();
  await page.setViewportSize({ width: 1480, height: 940 });
  await controls.locator(".conversation-trigger .picker-label").waitFor();
  assert.equal(await controls.locator(".picker-label:visible").count(), 2);
  await verifyLegacy(page);
}

// DNS 与代理均禁用，全新临时用户目录不读取现有浏览器数据。只响应五个指定源的模拟网页。
const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  headless: true,
  locale: "zh-CN",
  colorScheme: "light",
  viewport: { width: 1480, height: 940 },
  args: [
    "--disable-extensions-except=" + root,
    "--load-extension=" + root,
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--no-proxy-server",
    "--disable-background-networking",
  ],
});
context.setDefaultTimeout(12000);
try {
  const errors = [];
  const unexpected = [];
  context.on("weberror", (event) => errors.push(event.error().stack));
  await context.route(/^https?:/, (route) => {
    const req = route.request();
    if (req.resourceType() === "document") {
      const origin = new URL(req.url()).origin;
      if (origins.includes(origin))
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: mockPage });
      unexpected.push(origin);
    }
    return route.abort();
  });
  await context.addCookies(
    ["chatglm_token", "chatglm_refresh_token"].map((name) => ({
      name,
      value: "offline-test-only",
      url: sites.ChatGLM,
      secure: true,
      sameSite: "None",
    })),
  );
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const page = await context.newPage();
  try {
    await run(page, new URL("/chatHub.html", worker.url()).href);
    assert.deepEqual(unexpected, [], "打开了不在五站范围内的网页");
    assert.deepEqual(errors, [], "浏览器出现脚本异常");
  } catch (error) {
    console.error(
      "页面可见内容",
      (
        await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => "")
      ).slice(0, 700),
    );
    if (errors.length) console.error(errors);
    throw error;
  }
} finally {
  await context.close();
}
