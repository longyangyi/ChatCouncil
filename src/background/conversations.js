import { STORAGE_KEYS } from "../shared/core.js";
import {
  sanitizeConversationUrl as normalizeConversationUrl,
  normalizeSummaryParticipants as normalizeParticipants,
  createSerialQueue as createQueue,
  truncateConversationTitle as normalizeConversationName,
} from "../shared/hub.js";

// 已保存对话只记录链接、布局和摘要入口。列表排序使用全局 revision，单条编辑使用记录上的 revision。

function createConversationHandlers({ storage, config }) {
  const read = storage.get.bind(storage);
  const write = storage.set.bind(storage);
  const getConfig = config.getCurrentConfig.bind(config);
  const serialize = createQueue();
  const readState = async () => {
    const stored = await read(STORAGE_KEYS.savedConversations);
    return {
      records: Array.isArray(stored?.records) ? stored.records : [],
      deleted: Array.isArray(stored?.deleted) ? stored.deleted : [],
      revision: Number.isSafeInteger(stored?.revision) ? stored.revision : 0,
    };
  };
  // 已移除的平台仅允许保留原记录对应的 URL，不能新增其它链接。
  const validateGroups = async (groups, existing) => {
    const { chatApps } = await getConfig();
    const platforms = new Map(chatApps.map((app) => [app.id, app]));
    const previousEntries = new Map(
      existing?.groups.flatMap((group) => group.entries.map((entry) => [entry.id, entry])) ?? [],
    );
    if (!Array.isArray(groups) || !groups.length || groups.length > 8)
      throw Error("Invalid conversation layout");
    const entryIds = new Set();
    const groupIds = new Set();
    return groups.map((group) => {
      if (
        !group ||
        typeof group.id !== "string" ||
        !group.id ||
        groupIds.has(group.id) ||
        !Number.isFinite(group.weight) ||
        group.weight <= 0 ||
        !Array.isArray(group.entries) ||
        !group.entries.length ||
        group.entries.length > 100
      )
        throw Error("Invalid conversation group");
      groupIds.add(group.id);
      const entries = group.entries.map((entry) => {
        if (
          !entry ||
          typeof entry.id !== "string" ||
          !entry.id ||
          entryIds.has(entry.id) ||
          typeof entry.appId !== "string"
        )
          throw Error("Invalid conversation entry");
        entryIds.add(entry.id);
        const platform = platforms.get(entry.appId);
        const previous = previousEntries.get(entry.id);
        const url = normalizeConversationUrl(entry.url, platform);
        if (
          !url ||
          (!platform && (!previous || previous.appId !== entry.appId || previous.url !== url))
        )
          throw Error("Invalid conversation URL");
        return {
          id: entry.id,
          appId: entry.appId,
          url,
          title: typeof entry.title === "string" ? entry.title.slice(0, 2048) : "",
        };
      });
      return {
        id: group.id,
        weight: group.weight,
        activeEntryId: entries.some((item) => item.id === group.activeEntryId)
          ? group.activeEntryId
          : entries[0].id,
        entries,
      };
    });
  };
  const validateSummary = async (summary, existing) => {
    if (summary === undefined) return existing?.summary;
    if (!summary || typeof summary.appId !== "string" || !summary.appId)
      throw Error("Invalid conversation summary");
    const { chatApps } = await getConfig();
    const platform = chatApps.find((app) => app.id === summary.appId);
    const previous = existing?.summary;
    const url = normalizeConversationUrl(summary.url, platform);
    if (!url || (!platform && (previous?.appId !== summary.appId || previous.url !== url)))
      throw Error("Invalid conversation summary URL");
    const participants = normalizeParticipants(summary.participants);
    return {
      appId: summary.appId,
      url,
      title: typeof summary.title === "string" ? summary.title.slice(0, 2048) : "",
      ...(participants
        ? {
            participants,
          }
        : {}),
    };
  };
  return {
    getConversations: () =>
      serialize(async () => {
        const { records, revision } = await readState();
        return {
          records,
          revision,
        };
      }),
    // 删除记录的 ID 进入有界列表，防止迟到的创建请求把该记录重新插入。
    mutateConversation: (request) =>
      serialize(async () => {
        if (!request || typeof request.id !== "string" || !request.id || request.id.length > 128)
          throw Error("Invalid conversation");
        const state = await readState();
        const existing = state.records.find((item) => item.id === request.id);
        if (request.type === "reorder") {
          if (
            !Number.isSafeInteger(request.expectedRevision) ||
            typeof request.targetId !== "string" ||
            !request.targetId ||
            request.targetId.length > 128
          )
            throw Error("Invalid conversation order");
          const from = state.records.findIndex((item) => item.id === request.id);
          const to = state.records.findIndex((item) => item.id === request.targetId);
          if (state.revision !== request.expectedRevision || from < 0 || to < 0)
            return {
              applied: false,
              records: state.records,
              revision: state.revision,
            };
          if (from === to)
            return {
              applied: true,
              records: state.records,
              revision: state.revision,
            };
          const [moved] = state.records.splice(from, 1);
          state.records.splice(to, 0, moved);
        } else if (request.type === "create") {
          if (existing)
            return {
              applied: true,
              records: state.records,
              revision: state.revision,
            };
          if (state.deleted.includes(request.id))
            return {
              applied: false,
              records: state.records,
              revision: state.revision,
            };
          const name = normalizeConversationName(
            typeof request.name === "string" ? request.name : "",
          );
          if (!name) throw Error("A conversation name is required");
          const groups = await validateGroups(request.groups);
          const summary = await validateSummary(request.summary);
          state.records.unshift({
            id: request.id,
            name,
            createdAt: Date.now(),
            revision: 0,
            groups,
            ...(summary
              ? {
                  summary,
                }
              : {}),
          });
        } else {
          if (!existing || existing.revision !== request.expectedRevision)
            return {
              applied: false,
              records: state.records,
              revision: state.revision,
            };
          if (request.type === "delete") {
            state.records = state.records.filter((item) => item.id !== request.id);
            state.deleted = [...state.deleted, request.id].slice(-1024);
          } else if (request.type === "rename") {
            const name = normalizeConversationName(
              typeof request.name === "string" ? request.name : "",
            );
            if (!name) throw Error("A conversation name is required");
            state.records = state.records.map((item) =>
              item.id === request.id
                ? {
                    ...item,
                    name,
                    revision: item.revision + 1,
                  }
                : item,
            );
          } else if (request.type === "update") {
            const groups = await validateGroups(request.groups, existing);
            const summary = await validateSummary(request.summary, existing);
            state.records = state.records.map((item) =>
              item.id === request.id
                ? {
                    ...item,
                    groups,
                    ...(summary
                      ? {
                          summary,
                        }
                      : {}),
                    revision: item.revision + 1,
                  }
                : item,
            );
          } else throw Error("Invalid conversation action");
        }
        state.revision++;
        await write(STORAGE_KEYS.savedConversations, state);
        return {
          applied: true,
          records: state.records,
          revision: state.revision,
        };
      }),
  };
}

export { createConversationHandlers };
