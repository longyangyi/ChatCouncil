import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { HUB_MESSAGE_SOURCE } from "../src/shared/protocol.js";
import { createOptionHandlers } from "../src/background/options.js";
import { createConversationHandlers } from "../src/background/conversations.js";
import { PLATFORM_IDS } from "../src/shared/five.js";
import { createConfigStore, BUILTIN_CONFIG, RUNTIME_INFO } from "../src/shared/hub.js";
import { STORAGE_KEYS } from "../src/shared/core.js";

function makeFixture(initial = {}) {
  // 与浏览器存储一样，读取和保存均拷贝对象，避免测试中的引用绕过写入逻辑。
  const values = new Map(Object.entries(initial));
  const storage = {
    get: async (key) => structuredClone(values.get(key)),
    set: async (key, value) => {
      values.set(key, structuredClone(value));
    },
    remove: async (key) => {
      values.delete(key);
    },
  };
  const config = createConfigStore({
    storage,
    builtin: BUILTIN_CONFIG,
    configRuntimeVersion: RUNTIME_INFO.configRuntimeVersion,
  });
  return { storage, config, language: () => "zh-CN" };
}

test("平台只读取内置五站，忽略旧缓存、同名自定义覆盖和外部配置", async () => {
  const stale = {
    ...BUILTIN_CONFIG,
    version: "999999999",
    chatApps: [{ id: "ChatGPT", url: "https://obsolete.example/" }],
    chatGroups: [{ id: "other", chatAppIds: ["ChatGPT"] }],
  };
  const { storage, config } = makeFixture({
    [STORAGE_KEYS.customConfig]: stale.chatApps,
    [STORAGE_KEYS.cachedConfig]: stale,
  });
  const current = await config.getCurrentConfig();
  assert.deepEqual(
    current.chatApps.map(({ id }) => id),
    PLATFORM_IDS,
  );
  assert.equal(current.chatApps[0].url, "https://chatgpt.com/");
  assert.equal((await config.getConfigInfo()).isUsingCache, false);
  assert.equal(config.saveRemoteConfig, undefined);
  assert.equal(config.writeCustomConfigs, undefined);
  assert.deepEqual(await storage.get(STORAGE_KEYS.cachedConfig), stale);
  assert.deepEqual(await storage.get(STORAGE_KEYS.customConfig), stale.chatApps);
});

test("内置配置的结构和版本仍然需要通过校验", () => {
  for (const patch of [
    { schemaVersion: 1 },
    { minExtensionVersion: "999.0.0" },
    { version: "invalid" },
  ]) {
    const store = createConfigStore({
      builtin: { ...BUILTIN_CONFIG, ...patch },
      configRuntimeVersion: RUNTIME_INFO.configRuntimeVersion,
    });
    assert.throws(() => store.getBuiltinConfig());
  }
});

test("不同窗口同时保存布局时防止覆盖，重复提交同一内容时可重试", async () => {
  const { updateOptions, saveLayout } = createOptionHandlers(makeFixture());
  const { layoutRevision, layoutPresets, activeLayoutPresetId } = await updateOptions({});
  const request = (name) => ({
    expectedRevision: layoutRevision,
    patch: {
      layoutPresets: layoutPresets.map((preset) => ({ ...preset, name })),
      activeLayoutPresetId,
    },
  });
  const [first, second] = await Promise.all([saveLayout(request("A")), saveLayout(request("B"))]);
  assert.equal(first.applied, true);
  assert.equal(second.applied, false);
  assert.equal(second.options.layoutPresets[0].name, "A");
  const retry = await saveLayout(request("A"));
  assert.equal(retry.applied, true);
  assert.equal(retry.options.layoutRevision, layoutRevision + 1);
});

test("对话保存会清理跟踪参数，删除后拒绝过期的创建请求", async () => {
  const fixture = makeFixture();
  const { mutateConversation, getConversations } = createConversationHandlers(fixture);
  const app = (await fixture.config.getCurrentConfig()).chatApps[0];
  const message = (url) => ({
    type: "create",
    id: "sample",
    name: "2026",
    groups: [{ id: "group", weight: 1, entries: [{ id: "entry", appId: app.id, url }] }],
  });
  await assert.rejects(
    mutateConversation(message(app.url + "?token=demo")),
    /Invalid conversation URL/,
  );
  const create = message(app.url + "?utm_source=smoke");
  const saved = await mutateConversation(create);
  assert.equal(saved.records[0].groups[0].entries[0].url, app.url);
  await mutateConversation({ type: "delete", id: "sample", expectedRevision: 0 });
  assert.equal((await mutateConversation(create)).applied, false);
  assert.deepEqual(await getConversations(), { records: [], revision: 2 });
});

test("后台仅注册五站和登录提示，升级后移除旧脚本、网络规则和卸载 URL", async (t) => {
  const listeners = [],
    installs = [],
    clicks = [],
    removed = [],
    urls = [],
    uninstall = [];
  let scripts, rules;
  const previous = globalThis.chrome;
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  });
  globalThis.chrome = {
    runtime: {
      id: "local-id",
      getURL: (path) => "chrome-extension://local-id/" + path,
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener: (fn) => installs.push(fn) },
      setUninstallURL: async (url) => uninstall.push(url),
    },
    action: { onClicked: { addListener: (fn) => clicks.push(fn) } },
    tabs: { create: async ({ url }) => urls.push(url) },
    scripting: {
      getRegisteredContentScripts: async () => [{ id: "previous-platform" }],
      unregisterContentScripts: async ({ ids }) => removed.push(...ids),
      registerContentScripts: async (value) => {
        scripts = value;
      },
    },
    declarativeNetRequest: {
      getDynamicRules: async () => [{ id: 19 }],
      updateDynamicRules: async (value) => {
        rules = value;
      },
      getSessionRules: async () => [],
    },
  };
  await import("../src/background/index.js?local-only");
  const sender = { id: chrome.runtime.id, url: chrome.runtime.getURL("chatHub.html") };
  const dispatch = (action, respond) =>
    listeners.some((fn) => fn({ source: HUB_MESSAGE_SOURCE, action }, sender, respond) === true);
  const ready = Promise.withResolvers();
  assert.equal(dispatch("initializeConfigs", ready.resolve), true);
  const config = await ready.promise;
  assert.deepEqual(
    config.chatApps.map((app) => app.id),
    PLATFORM_IDS,
  );
  for (const action of [
    "applyRemoteConfig",
    "saveCustomConfigs",
    "clearCustomConfigs",
    "feedbackInvitation",
    "surveyInvitation",
    "shareInvitation",
    "sch:read-lingguang-reply-frame",
  ]) {
    assert.equal(
      dispatch(action, () => {}),
      false,
      action,
    );
  }
  assert.deepEqual(removed, ["previous-platform"]);
  assert.deepEqual(rules.removeRuleIds, [19]);
  assert.equal(scripts.length, 3);
  const origins = config.chatApps.map((app) => new URL(app.url).origin + "/*").sort();
  for (const id of ["main-content-script", "priority-script"]) {
    const entry = scripts.find((script) => script.id === id);
    assert.deepEqual([...entry.matches].sort(), origins);
  }
  const login = scripts.find((entry) => entry.id === "login-page-script");
  assert.ok(login.matches.includes("https://accounts.google.com/*"));
  assert.ok(login.matches.includes("https://auth.openai.com/*"));
  const manifest = JSON.parse(
    await readFile(new URL("../src/manifest.json", import.meta.url), "utf8"),
  );
  assert.deepEqual([...origins, ...login.matches].sort(), [...manifest.host_permissions].sort());
  assert.doesNotMatch(
    JSON.stringify([scripts, rules]),
    /lingguang|perplexity|claude\.ai|x\.ai|mistral|meta\.com|manus\.im/i,
  );
  assert.ok(rules.addRules.some((rule) => rule.condition.urlFilter?.includes("chatglm.cn/")));
  assert.ok(rules.addRules[0].condition.requestDomains.includes("chat.deepseek.com"));
  for (const fn of installs) fn({ reason: "update" });
  assert.deepEqual(uninstall, [""]);
  assert.deepEqual(urls, []);
  for (const fn of clicks) fn();
  assert.deepEqual(urls, [chrome.runtime.getURL("chatHub.html")]);
});
