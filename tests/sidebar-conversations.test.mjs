import test from "node:test";
import assert from "node:assert/strict";
import { createHubLayout } from "../src/ui/stores/layout.js";
import { createOptionHandlers } from "../src/background/options.js";
import { getPlatformIdGroups } from "../src/shared/workspace/instances.js";
import { conversationName } from "../src/ui/workspace/conversationNames.js";

const apps = [
  { id: "DeepSeek", url: "https://first.example/" },
  { id: "ChatGPT", url: "https://second.example/" },
  { id: "Gemini", url: "https://third.example/" },
];
const first = {
  id: "original",
  name: "日常使用",
  chatAppIdGroups: [["DeepSeek"], ["ChatGPT"], ["Gemini"]],
  columns: [
    { id: "left", weight: 2 },
    { id: "middle", weight: 3 },
    { id: "right", weight: 1 },
  ],
};

function fixture() {
  const data = new Map();
  const storage = {
    get: async (key) => structuredClone(data.get(key)),
    set: async (key, value) => data.set(key, structuredClone(value)),
    remove: async (key) => data.delete(key),
  };
  const handlers = createOptionHandlers({
    storage,
    config: { getCurrentConfig: () => ({ chatApps: apps }) },
    language: () => "zh-CN",
  });
  async function load(platforms = apps) {
    if (!data.size)
      await handlers.updateOptions({
        language: "zh-CN",
        layoutPresets: [first],
        activeLayoutPresetId: first.id,
        workspaceDefaultsVersion: 1,
      });
    const options = await handlers.updateOptions({});
    const layout = createHubLayout((patch, expectedRevision) =>
      handlers.saveLayout({ patch, expectedRevision }),
    );
    await layout.loadConversationLinks(storage, options.layoutPresets);
    layout.initialize(options, platforms);
    return layout;
  }
  return { data, load };
}

test("新建对话保留原平台排列和列宽，切换时保活同一批标签", async () => {
  const { load } = fixture();
  const layout = await load();
  await layout.setKeepAlive(true);
  const left = layout.getState().groups[0];
  layout.setActiveChat(left.groupId, left.chats[0].instanceId);
  const before = layout.getState();
  assert.equal(conversationName(before.presets[0], "zh-CN"), "日常使用");
  await layout.createConversation();
  const next = layout.getState();
  const current = next.presets[0];
  assert.equal(next.activePresetId, current.id);
  assert.equal(current.name, "新对话");
  assert.deepEqual(getPlatformIdGroups(next.groups), first.chatAppIdGroups);
  assert.equal(next.activeChats[next.groups[0].groupId], next.groups[0].chats[0].instanceId);
  assert.deepEqual(
    current.columns.map((c) => c.weight),
    [2, 3, 1],
  );
  assert.notEqual(current.columns[0].id, first.columns[0].id);
  assert.notEqual(next.groups[0].chats[0].instanceId, before.groups[0].chats[0].instanceId);
  assert.ok(next.groups.every((group) => group.chats.every((chat) => !chat.initialUrl)));
  await layout.updatePreset(current.id, { name: "读书笔记" });
  await layout.switchPreset(first.id);
  assert.equal(layout.getState().groups[0].chats[0], before.groups[0].chats[0]);
  const reloaded = await load();
  assert.equal(reloaded.getState().activePresetId, first.id);
  assert.deepEqual(
    reloaded.getState().presets.map((row) => row.name),
    ["读书笔记", "日常使用"],
  );
});

test("持久化本地会话链接和活动标签，不保存令牌、跨域链接和登录页", async () => {
  const { load, data } = fixture();
  const layout = await load();
  const ids = layout
    .getState()
    .groups.flatMap((group) => group.chats.map((chat) => chat.instanceId));
  const group = layout.getState().groups[0];
  layout.setActiveChat(group.groupId, ids[1]);
  layout.setPageCapture(async () => ({
    [ids[0]]: "https://first.example/c/abc?utm_source=sample",
    [ids[1]]: "https://second.example/chat?token=sensitive",
    [ids[2]]: "https://other.example/third",
  }));
  await layout.captureConversationLinks();
  const snapshot = [...data.values()].find((entry) => entry.urls);
  assert.deepEqual(snapshot.urls, [["https://first.example/c/abc"], [null], [null]]);
  assert.deepEqual(snapshot.selected, [0, 0, 0]);
  layout.setPageCapture(async () => ({ [ids[1]]: "https://second.example/login" }));
  await layout.createConversation();
  assert.ok(!JSON.stringify([...data.values()]).includes("/login"));
  await layout.switchPreset(first.id);
  assert.equal(layout.getLastSwitchOutcome(), "url_restored");
  for (const active of [layout, await load()]) {
    const { groups, activeChats } = active.getState();
    assert.equal(groups[0].chats[0].initialUrl, "https://first.example/c/abc");
    assert.equal(activeChats[groups[1].groupId], groups[1].chats[0].instanceId);
    assert.equal(groups[1].chats[0].initialUrl, undefined);
  }
  const changed = await load([
    { id: "DeepSeek", url: "https://changed.example/" },
    ...apps.slice(1),
  ]);
  assert.equal(changed.getState().groups[0].chats[0].initialUrl, undefined);
});

test("删除最后一条时保留空白入口，旧的延迟查询不能还原地址", async () => {
  const { load, data } = fixture();
  const layout = await load();
  const delayed = Promise.withResolvers();
  const id = layout.getState().groups[0].chats[0].instanceId;
  layout.setPageCapture(async () => ({ [id]: "https://first.example/chat/initial" }));
  await layout.captureConversationLinks();
  layout.setPageCapture(() => delayed.promise);
  const pending = layout.captureConversationLinks();
  await layout.deletePreset(first.id);
  delayed.resolve({ [id]: "https://first.example/chat/late" });
  await pending;
  assert.ok(![...data.values()].some((entry) => entry.urls));
  const { presets, activePresetId, groups } = (await load()).getState();
  assert.equal(presets.length, 1);
  assert.notEqual(activePresetId, first.id);
  assert.equal(presets[0].id, activePresetId);
  assert.equal(presets[0].name, "新对话");
  assert.deepEqual(getPlatformIdGroups(groups), first.chatAppIdGroups);
  assert.equal(groups[0].chats[0].initialUrl, undefined);
});

test("旧版多标签保存记录拆列打开，新建对话只继承平台，不复制旧链接", async () => {
  const { load } = fixture();
  const layout = await load();
  const record = {
    id: "saved",
    name: "早期对话",
    revision: 0,
    groups: [
      {
        id: "group",
        weight: 1,
        activeEntryId: "entry",
        entries: [
          { id: "entry", appId: "ChatGPT", url: "https://second.example/chat/one" },
          { id: "other", appId: "DeepSeek", url: "https://first.example/chat/two" },
        ],
      },
    ],
  };
  await layout.openConversation(record);
  assert.equal(layout.getState().groups[0].chats[0].initialUrl, record.groups[0].entries[0].url);
  await layout.createConversation();
  const { groups, presets, conversation } = layout.getState();
  assert.deepEqual(getPlatformIdGroups(groups), [["ChatGPT"], ["DeepSeek"]]);
  assert.equal(presets.length, 2);
  assert.equal(conversation, undefined);
  assert.ok(groups[0].chats.every((chat) => !chat.initialUrl));
  await layout.openConversation(record);
  assert.equal(layout.getState().conversation.id, record.id);
});
