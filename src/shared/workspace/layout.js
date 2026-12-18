// 检查列与可用平台的对应关系，兼容旧版 chatAppIds 和 chatAppIdGroups。
import { createId } from "../environment.js";
import { normalizeSummary, isDefaultSummary } from "./summary.js";
import { PLATFORM_IDS, isSupportedPlatform } from "../five.js";
import { defaultWorkspaceName } from "./defaults.js";
import { normalizeWorkspaceIdentity, deduplicateWorkspaceNames } from "./identity.js";

export function normalizeColumnWeight(value) {
  return typeof value == `number` && Number.isFinite(value) && value > 0 ? value : 1;
}

export function normalizeColumns(columns, count) {
  const input = Array.isArray(columns) ? columns : [];
  const used = new Set();
  return Array.from(
    {
      length: count,
    },
    (unused, index) => {
      const column = input[index];
      const id =
        typeof column?.id == `string` && column.id.trim() && !used.has(column.id)
          ? column.id
          : createId();
      used.add(id);
      return {
        id,
        weight: normalizeColumnWeight(column?.weight),
      };
    },
  );
}

// 旧版本的两套默认布局会在升级时展开为五站。其它组合保留已有的次序与列宽。
export function isPreviousDefault(groups) {
  const ids = Array.isArray(groups) ? groups.flat().join(",") : "";
  return ids === "DeepSeek,DouBao,Qwen" || ids === "ChatGPT,Gemini,Claude";
}

export function normalizeWorkspaceLayout(preset, apps, fallback) {
  const available = new Set(apps.map((app) => app.id).filter(isSupportedPlatform));
  const input = preset.chatAppIdGroups;
  const retained = new Map();
  if (Array.isArray(input)) {
    input.forEach((group, index) => {
      if (!Array.isArray(group)) return;
      for (const id of group) {
        if (available.has(id) && !retained.has(id)) retained.set(id, preset.columns?.[index]);
      }
    });
  }
  // 明确的 [] 表示用户关闭了最后一个窗口。不要在重新加载时自动补回五列。
  const ids =
    isPreviousDefault(input) || (!retained.size && !(Array.isArray(input) && !input.length))
      ? fallback.flat().filter((id) => available.has(id))
      : [...retained.keys()];
  const groups = ids.map((id) => [id]);
  const columns = normalizeColumns(
    ids.map((id) => retained.get(id)),
    groups.length,
  );
  const summary = normalizeSummary(
    preset.summary,
    columns.map((column) => column.id),
  );
  return {
    chatAppIdGroups: groups,
    columns,
    ...(isDefaultSummary(summary) ? {} : { summary }),
  };
}

export function getDefaultPlatformGroups(_language, apps) {
  const available = new Set(apps.map((app) => app.id));
  return PLATFORM_IDS.filter((id) => available.has(id)).map((id) => [id]);
}

export function resolveWorkspaces(options, apps) {
  const fallback = getDefaultPlatformGroups(options.language, apps);
  const used = new Set();
  const presets = (Array.isArray(options.layoutPresets) ? options.layoutPresets : [])
    .filter((item) => item && typeof item == `object`)
    .map((preset) => {
      const id =
        typeof preset.id == `string` && preset.id && !used.has(preset.id) ? preset.id : createId();
      used.add(id);
      return {
        id,
        ...normalizeWorkspaceIdentity(preset),
        ...normalizeWorkspaceLayout(preset, apps, fallback),
      };
    });
  if (!presets.length) {
    const legacy = options.chatAppIdGroups?.length
      ? options.chatAppIdGroups
      : options.chatAppIds?.length
        ? options.chatAppIds.map((id) => [id])
        : undefined;
    const { chatAppIdGroups: groups, columns } = normalizeWorkspaceLayout(
      { chatAppIdGroups: legacy },
      apps,
      fallback,
    );
    const firstRun =
      !options.layoutPresets?.length &&
      options.chatAppIdGroups === undefined &&
      options.chatAppIds === undefined &&
      !options.activeLayoutPresetId;
    presets.push({
      id: createId(),
      ...(firstRun
        ? {
            name: defaultWorkspaceName(options.language),
          }
        : {}),
      chatAppIdGroups: groups,
      columns,
    });
  }
  const activeId = presets.some((preset) => preset.id === options.activeLayoutPresetId)
    ? options.activeLayoutPresetId
    : presets[0].id;
  return {
    presets: deduplicateWorkspaceNames(presets),
    activeId,
  };
}
