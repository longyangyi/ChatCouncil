import { createId } from "../../shared/environment.js";
import {
  normalizeWorkspaceLayout,
  getDefaultPlatformGroups,
} from "../../shared/workspace/layout.js";
import {
  CONVERSATION_PREFIX,
  createChatGroups,
  getPlatformIdGroups,
  normalizeSummary,
  sanitizeConversationUrl,
} from "../../shared/hub.js";

export const isConversationPreset = (preset) => preset.id.startsWith(CONVERSATION_PREFIX);
export const savedPresets = (layout) =>
  layout.presets.filter((preset) => !isConversationPreset(preset));
// 按平台选取旧版链接。相同平台重复出现时，优先使用当时选中的标签。
export function projectConversation(record, apps) {
  const preset = toConversationPreset(record);
  const layout = normalizeWorkspaceLayout(preset, apps, getDefaultPlatformGroups(undefined, apps));
  const selected = new Map();
  for (const group of record.groups) {
    for (const entry of group.entries) {
      const config = apps.find((app) => app.id === entry.appId);
      const url = config && sanitizeConversationUrl(entry.url, config);
      if (url && (!selected.has(entry.appId) || group.activeEntryId === entry.id)) {
        selected.set(entry.appId, { ...entry, url });
      }
    }
  }
  const groups = layout.chatAppIdGroups.map(([appId], index) => {
    const entry = selected.get(appId) ?? {
      id: createId(),
      appId,
      url: apps.find((app) => app.id === appId).url,
      title: "",
    };
    return { ...layout.columns[index], activeEntryId: entry.id, entries: [entry] };
  });
  return { ...record, groups };
}

export function toConversationPreset(record) {
  return {
    id: CONVERSATION_PREFIX + record.id,
    name: record.name,
    chatAppIdGroups: record.groups.map((group) => group.entries.map((entry) => entry.appId)),
    columns: record.groups.map((group) => ({
      id: group.id,
      weight: group.weight,
    })),
  };
}
export function createConversationLayout(record) {
  const preset = toConversationPreset(record);
  const groups = createChatGroups(preset.chatAppIdGroups, preset.columns).map(
    (group, groupIndex) => ({
      ...group,
      chats: group.chats.map((chat, chatIndex) => ({
        ...chat,
        entryId: record.groups[groupIndex].entries[chatIndex].id,
        initialUrl: record.groups[groupIndex].entries[chatIndex].url,
      })),
    }),
  );
  return {
    preset,
    groups,
    focus: Object.fromEntries(
      groups.map((group, groupIndex) => [
        group.groupId,
        group.chats.find((chat) => chat.entryId === record.groups[groupIndex].activeEntryId)
          ?.instanceId ?? group.chats[0].instanceId,
      ]),
    ),
  };
}

// 复用已保存条目的稳定 ID。新增聊天尚未写入时，先把运行时实例 ID 作为条目 ID。
export function serializeConversationGroups(record, groups, preset, activeChats, configs) {
  const entries = new Map(
    record.groups.flatMap((group) => group.entries.map((entry) => [entry.id, entry])),
  );
  return groups.map((group, index) => {
    const serializedEntries = group.chats.map((chat) => {
      const entryId = chat.entryId ?? chat.instanceId;
      const saved = entries.get(entryId);
      const config = configs.find((app) => app.id === chat.appId);
      return (
        saved ?? {
          id: entryId,
          appId: chat.appId,
          url: sanitizeConversationUrl(config?.url) ?? "",
          title: "",
        }
      );
    });
    const activeChat = group.chats.find((chat) => chat.instanceId === activeChats[group.groupId]);
    return {
      id: group.columnId,
      weight: preset.columns?.[index]?.weight ?? 1,
      activeEntryId: activeChat
        ? (activeChat.entryId ?? activeChat.instanceId)
        : serializedEntries[0].id,
      entries: serializedEntries,
    };
  });
}
export function updateConversationPage(record, groups, configs, instanceId, page) {
  const chat = groups
    .flatMap((group) => group.chats)
    .find((item) => item.instanceId === instanceId);
  const config = configs.find((app) => app.id === chat?.appId);
  if (!chat || !config) return;
  const url = sanitizeConversationUrl(page?.href, config);
  if (!url || typeof page?.title != "string") return;
  const title = page.title.slice(0, 2048);
  const entryId = chat.entryId ?? chat.instanceId;
  const original = record.groups
    .flatMap((group) => group.entries)
    .find((entry) => entry.id === entryId);
  if (!(!original || (original.url === url && original.title === title)))
    return record.groups.map((group) => ({
      ...group,
      entries: group.entries.map((entry) =>
        entry.id === entryId
          ? {
              ...entry,
              url,
              title,
            }
          : entry,
      ),
    }));
}
export function getSummaryLayout(layout) {
  const columnIds = layout.groups.map((group) => group.columnId);
  if (layout.conversation) return normalizeSummary(layout.conversationSummary, columnIds);
  const preset = layout.presets.find((item) => item.id === layout.activePresetId);
  return normalizeSummary(preset?.summary, columnIds);
}
export const LayoutConflictError = class extends Error {
  constructor() {
    super("Layout changed in another window or during this operation. Please retry your change.");
    this.name = "LayoutConflictError";
  }
};
export const LayoutReloadRequiredError = class extends LayoutConflictError {
  constructor() {
    super();
    this.name = "LayoutReloadRequiredError";
  }
};
export const DuplicatePresetNameError = class extends Error {
  constructor() {
    super("A space with this name already exists");
    this.name = "DuplicatePresetNameError";
  }
};
export const EMPTY_LAYOUT = {
  presets: [],
  activePresetId: "",
  groups: [],
  parked: [],
  activeChats: {},
};
export function matchesPreset(record, presets, excludeId) {
  const preset = presets.find((item) => item.id === record.presetId);
  return (
    !!preset &&
    !isConversationPreset(preset) &&
    record.presetId !== excludeId &&
    JSON.stringify(getPlatformIdGroups(record.groups)) === JSON.stringify(preset.chatAppIdGroups)
  );
}
export const PAGE_INFO_TIMEOUT_MS = 1000;

// 优先保留焦点。活动标签被移除时，先向左查找仍然存在的标签，再向右查找。
export function selectActiveChats(layout, groups, focus = {}) {
  const activeChats = {};
  for (let group of groups) {
    const ids = group.chats.map((chat) => chat.instanceId);
    const preferred = focus[group.groupId] ?? layout.activeChats[group.groupId];
    if (preferred && ids.includes(preferred)) {
      activeChats[group.groupId] = preferred;
      continue;
    }
    const previous =
      layout.groups
        .find((item) => item.groupId === group.groupId)
        ?.chats.map((chat) => chat.instanceId) ?? [];
    const previousIndex = preferred ? previous.indexOf(preferred) : -1;
    const nearest =
      previousIndex < 0
        ? undefined
        : (previous
            .slice(0, previousIndex)
            .reverse()
            .find((instanceId) => ids.includes(instanceId)) ??
          previous.slice(previousIndex + 1).find((instanceId) => ids.includes(instanceId)));
    activeChats[group.groupId] = nearest ?? ids[0];
  }
  return activeChats;
}
