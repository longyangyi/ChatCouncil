import {
  createSerialQueue,
  getPlatformIdGroups,
  isPlatformHome,
  sanitizeConversationUrl,
} from "../../shared/hub.js";
import { isSupportedPlatform } from "../../shared/five.js";
import { isLoginPath } from "../../shared/login.js";
import { PAGE_INFO_TIMEOUT_MS } from "./layout-helpers.js";

// 每条布局独立保存链接。仅保存平台地址及各列选中的标签，不保存问题、回答或附件。
const savedView = (id) => "conversationFiveView:v1:" + id;
const key = (id) => "conversationLinks:v1:" + id;
function chatLink(value, app) {
  if (!app) return;
  const href = sanitizeConversationUrl(value, app);
  if (!href || isLoginPath(new URL(href).pathname) || isPlatformHome(href, app)) return;
  return href;
}

export function createConversationLinks() {
  let storage;
  const snapshots = new Map();
  const pending = new Map();
  const views = new Map();
  const write = createSerialQueue();
  function matches(id, groups) {
    const snapshot = snapshots.get(id);
    return snapshot &&
      JSON.stringify(snapshot.appIds) === JSON.stringify(getPlatformIdGroups(groups))
      ? snapshot
      : undefined;
  }

  async function load(store, presets = []) {
    storage = store;
    if (!store || !Array.isArray(presets)) return;
    await Promise.all(
      presets.map(async (preset) => {
        const id = preset?.id;
        if (typeof id !== "string" || !id) return;
        const links = await store.get(key(id)).catch(() => undefined);
        if (Array.isArray(links?.urls)) snapshots.set(id, links);
      }),
    );
  }

  async function capture(space, readPages, platforms) {
    if (!readPages) return;
    const { presetId, groups, activeChats } = space;
    const request = Symbol();
    pending.set(presetId, request);
    const ids = groups.flatMap((group) => group.chats.map((chat) => chat.instanceId));
    let timer;
    let pages;
    try {
      pages = await Promise.race([
        readPages(ids),
        new Promise((resolve) => {
          timer = setTimeout(resolve, PAGE_INFO_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
    }
    if (!pages || pending.get(presetId) !== request) return;
    const previous = matches(presetId, groups);
    const urls = groups.map((group, index) =>
      group.chats.map((chat, tab) => {
        const href = pages[chat.instanceId];
        // 登录、切换和加载期间可能暂时读不到地址。此时不能把上一次成功的快照清空。
        const candidate = href ?? previous?.urls[index]?.[tab] ?? chat.initialUrl;
        return (
          chatLink(
            candidate,
            platforms.find((app) => app.id === chat.appId),
          ) ?? null
        );
      }),
    );
    const selected = groups.map((group) =>
      Math.max(
        0,
        group.chats.findIndex((chat) => chat.instanceId === activeChats[group.groupId]),
      ),
    );
    // 升级时额外保留一次旧多标签布局，避免清理显示列表时丢掉其余站点的链接。
    const old = snapshots.get(presetId);
    const legacy =
      old?.legacy ??
      (Array.isArray(old?.appIds) &&
      old.appIds.some(
        (group) => Array.isArray(group) && (group.length > 1 || !isSupportedPlatform(group[0])),
      )
        ? old
        : undefined);
    const snapshot = {
      appIds: getPlatformIdGroups(groups),
      urls,
      selected,
      ...(legacy ? { legacy } : {}),
    };
    if (JSON.stringify(snapshot) === JSON.stringify(previous)) return;
    snapshots.set(presetId, snapshot);
    await write(() => storage?.set(key(presetId), snapshot)).catch(() =>
      console.warn("[Hub] Could not save the local conversation links."),
    );
  }

  function restore(id, groups, platforms) {
    const snapshot = snapshots.get(id);
    if (!Array.isArray(snapshot?.appIds)) return { groups };
    // 多标签拆列、默认布局升级和拖动排序后按平台 ID 匹配，不按旧列号错配到别的网站。
    const byId = new Map();
    snapshot.appIds.forEach((ids, index) => {
      if (!Array.isArray(ids)) return;
      ids.forEach((appId, tab) => {
        const href = chatLink(
          snapshot.urls[index]?.[tab],
          platforms.find((app) => app.id === appId),
        );
        if (href && (!byId.has(appId) || tab === snapshot.selected?.[index])) byId.set(appId, href);
      });
    });
    for (const group of groups)
      for (const chat of group.chats) {
        const url = byId.get(chat.appId);
        if (url) chat.initialUrl = url;
      }
    return { groups };
  }

  // 旧版保存记录允许多标签且后台要求至少一列。五站视图另行保存，原记录不做破坏性迁移。
  async function loadView(record) {
    const groups = views.get(record.id) ?? (await storage?.get(savedView(record.id)));
    return Array.isArray(groups) ? { ...record, groups } : record;
  }
  async function saveView(record, groups, summary) {
    await write(() => storage?.set(savedView(record.id), groups));
    views.set(record.id, groups);
    return { ...record, groups, ...(summary ? { summary } : {}) };
  }
  async function forgetView(id) {
    views.delete(id);
    await write(() => storage?.remove(savedView(id)));
  }

  async function forget(id) {
    pending.delete(id);
    snapshots.delete(id);
    await write(() => storage?.remove(key(id)));
  }

  return { load, capture, restore, forget, loadView, saveView, forgetView };
}
