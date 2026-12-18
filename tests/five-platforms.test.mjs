import test from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";
import { STORAGE_KEYS } from "../src/shared/core.js";
import { filterToFive, PLATFORM_IDS, isSupportedPlatform } from "../src/shared/five.js";
import { getPlatformIdGroups } from "../src/shared/workspace/instances.js";
import { resolveWorkspaces } from "../src/shared/workspace/layout.js";
import { createHubLayout } from "../src/ui/stores/layout.js";
import { createOptionHandlers } from "../src/background/options.js";
const defaults = PLATFORM_IDS.map((id) => [id]);
const apps = BUILTIN_CONFIG.chatApps;
const legacy = [["DeepSeek"], ["DouBao"], ["Qwen"]];
function fixture(groups) {
  const data = new Map();
  if (groups)
    data.set(STORAGE_KEYS.options, {
      layoutPresets: [{ id: "old", name: "学习", chatAppIdGroups: groups }],
      activeLayoutPresetId: "old",
      workspaceDefaultsVersion: 1,
    });
  const storage = {
    get: async (key) => structuredClone(data.get(key)),
    set: async (key, value) => data.set(key, structuredClone(value)),
    remove: async (key) => data.delete(key),
  };
  const handlers = createOptionHandlers({
    storage,
    config: { getCurrentConfig: async () => BUILTIN_CONFIG },
    language: () => "zh-CN",
  });
  async function load() {
    const layout = createHubLayout((patch, expectedRevision) =>
      handlers.saveLayout({ patch, expectedRevision }),
    );
    const options = await handlers.updateOptions({});
    await layout.loadConversationLinks(storage, options.layoutPresets);
    layout.initialize(options, apps);
    return layout;
  }
  return { load, data, handlers };
}
const ids = (layout) => getPlatformIdGroups(layout.getState().groups);

test("各语言默认单站单列，配置顺序固定，旧自定义站点不能冒用内置名称", () => {
  const config = filterToFive(BUILTIN_CONFIG);
  assert.deepEqual(
    config.chatApps.map((app) => app.id),
    ["ChatGPT", "Gemini", "HunYuan", "ChatGLM", "DeepSeek"],
  );
  assert.equal(config.version, BUILTIN_CONFIG.version);
  assert.ok(config.chatGroups.every((group) => group.chatAppIds.every(isSupportedPlatform)));
  for (const language of ["zh-CN", "zh-TW", "en", "fr", "de", "ja", "pt-BR", "ru", "es", "ko"]) {
    const { presets } = resolveWorkspaces({ language }, apps);
    assert.deepEqual(presets[0].chatAppIdGroups, defaults);
  }
  const alias = filterToFive({
    ...BUILTIN_CONFIG,
    chatApps: [{ id: "ChatGPT", url: "https://example.org/" }, ...apps],
    chatGroups: [{ id: "custom", chatAppIds: ["ChatGPT"] }, ...BUILTIN_CONFIG.chatGroups],
  });
  assert.equal(alias.chatApps[0].url, "https://chatgpt.com/");
});

test("旧三站默认升级后保留名称及 DeepSeek 会话，隐藏链接不被覆写", async () => {
  const { load, data } = fixture(legacy);
  const key = "conversationLinks:v1:old";
  const snapshot = {
    appIds: legacy,
    urls: [
      ["https://chat.deepseek.com/a/chat/s/demo"],
      ["https://www.doubao.com/chat/old"],
      [null],
    ],
  };
  data.set(key, snapshot);
  const layout = await load();
  assert.deepEqual(ids(layout), defaults);
  assert.equal(layout.getState().presets[0].name, "学习");
  assert.equal(layout.getState().groups.at(-1).chats[0].initialUrl, snapshot.urls[0][0]);
  layout.setPageCapture(async () => ({}));
  await layout.captureConversationLinks();
  assert.deepEqual(data.get(key).legacy, snapshot);
  assert.equal((await load()).getState().groups.at(-1).chats[0].initialUrl, snapshot.urls[0][0]);
});

test("旧多标签拆列去重，能删至空白、刷新、批量添加和移动，拒绝重复与非五站", async () => {
  const { load } = fixture([
    ["DeepSeek", "Gemini", "Qwen"],
    ["DeepSeek", "ChatGPT"],
  ]);
  const layout = await load();
  assert.deepEqual(ids(layout), [["DeepSeek"], ["Gemini"], ["ChatGPT"]]);
  await layout.addGroup(["DeepSeek", "DouBao"]);
  assert.equal(ids(layout).length, 3);
  for (const group of layout.getState().groups) await layout.removeGroup(group.groupId);
  assert.deepEqual(ids(layout), []);
  const resumed = await load();
  assert.deepEqual(ids(resumed), []);
  await resumed.addGroup(["ChatGPT", "HunYuan", "HunYuan", "Claude"]);
  await resumed.addChat("ChatGLM", resumed.getState().groups[0].groupId);
  assert.deepEqual(ids(resumed), [["ChatGPT"], ["HunYuan"], ["ChatGLM"]]);
  const [first, second] = resumed.getState().groups;
  await resumed.replaceChat(first.chats[0].instanceId, "ChatGLM");
  await resumed.moveChat(first.chats[0].instanceId, second.groupId);
  assert.deepEqual(ids(resumed), [["HunYuan"], ["ChatGPT"], ["ChatGLM"]]);
  for (const group of resumed.getState().groups)
    await resumed.removeChat(group.chats[0].instanceId);
  assert.deepEqual(ids(await load()), []);
});

test("旧记录原样保留，五站视图可单独保存为零列并追加新站点", async () => {
  const { load } = fixture();
  const layout = await load();
  const record = {
    id: "saved",
    name: "出行",
    revision: 1,
    groups: [
      {
        id: "g",
        weight: 2,
        activeEntryId: "b",
        entries: [
          { id: "a", appId: "ChatGPT", url: "https://chatgpt.com/c/one" },
          { id: "b", appId: "ChatGPT", url: "https://chatgpt.com/c/two" },
          { id: "c", appId: "DouBao", url: "https://www.doubao.com/chat/three" },
        ],
      },
    ],
  };
  const original = structuredClone(record);
  await layout.openConversation(record);
  assert.deepEqual(ids(layout), [["ChatGPT"]]);
  assert.equal(layout.getState().groups[0].chats[0].initialUrl, "https://chatgpt.com/c/two");
  await layout.removeChat(layout.getState().groups[0].chats[0].instanceId);
  const restored = await load();
  await restored.openConversation(record);
  assert.deepEqual(ids(restored), []);
  await restored.addGroup(["DeepSeek"]);
  assert.deepEqual(ids(restored), [["DeepSeek"]]);
  assert.deepEqual(record, original);
});

test("外部启动只解析五站，拒绝包含不支持站点的自动分发请求", async () => {
  const { handlers } = fixture(legacy);
  await assert.rejects(
    handlers.resolveExternalLayout({ platforms: ["ChatGPT", "DouBao"] }),
    /UNKNOWN_PLATFORM/,
  );
  const { options, presetId } = await handlers.resolveExternalLayout({
    platforms: ["gemini", "ChatGPT", "Gemini"],
  });
  assert.deepEqual(options.layoutPresets.find((item) => item.id === presetId).chatAppIdGroups, [
    ["Gemini"],
    ["ChatGPT"],
  ]);
});
