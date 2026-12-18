import { filterToFive, PLATFORM_IDS } from "../shared/five.js";
import { createId } from "../shared/environment.js";
import { STORAGE_KEYS } from "../shared/core.js";
import {
  resolveWorkspaces as resolveLayoutPresets,
  normalizeColumns,
  normalizeLanguage,
  COLUMN_LIMIT_ERROR,
  DEFAULT_OPTIONS,
  resolveLaunchPlatforms as parseRequestedPlatforms,
  LAUNCH_ERRORS as EXTERNAL_LAYOUT_ERRORS,
  findMatchingWorkspace as findMatchingPreset,
  defaultWorkspaceName,
  createSerialQueue as createQueue,
  Language,
  resolveLanguage,
} from "../shared/hub.js";

// 保留旧版设置兼容逻辑。布局的 revision 独立于其它偏好设置，多窗口同时保存时用来判断冲突。

const canonicalJson = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );

// 系统语言在使用时读取，用户显式选择的语言保持不变。
function getLanguage(language, getSystemLanguage) {
  return language === Language.System ? resolveLanguage(language, getSystemLanguage()) : language;
}
const WORKSPACE_DEFAULTS_VERSION = 2;
const needsWorkspaceDefaults = (options) =>
  !((options.workspaceDefaultsVersion ?? 0) >= WORKSPACE_DEFAULTS_VERSION);

function workspaceDefaults(options, chatApps, language) {
  if (!needsWorkspaceDefaults(options)) return {};
  const { presets, activeId } = resolveLayoutPresets(
    {
      ...options,
      language,
    },
    chatApps,
  );
  return {
    workspaceDefaultsVersion: WORKSPACE_DEFAULTS_VERSION,
    sendBarPosition: "bottom",
    colMaxCount:
      Number.isInteger(options.colMaxCount) &&
      options.colMaxCount >= 0 &&
      options.colMaxCount <= PLATFORM_IDS.length
        ? options.colMaxCount
        : 0,
    layoutPresets:
      presets.length === 1 && !presets[0].name
        ? [
            {
              ...presets[0],
              name: defaultWorkspaceName(language),
            },
          ]
        : presets,
    activeLayoutPresetId: activeId,
  };
}

function createOptionHandlers({ storage, config, language }) {
  const read = storage.get.bind(storage);
  const write = storage.set.bind(storage);
  const getConfig = async () => filterToFive(await config.getCurrentConfig());
  const effectiveLanguage = (value) => getLanguage(value, language);
  const serialize = createQueue();
  let migrationRequired = false;
  const readOptions = async () => {
    const stored = await read(STORAGE_KEYS.options);
    let onboardingCompleted = stored?.onboardingCompleted;
    if (typeof onboardingCompleted !== "boolean") {
      const history =
        stored === undefined
          ? await Promise.all([
              read(STORAGE_KEYS.lastWelcomeVersion),
              read(STORAGE_KEYS.lastWorkspaceWelcomeVersion),
              read(STORAGE_KEYS.firstUsedAt),
            ])
          : [];
      onboardingCompleted =
        stored !== undefined ||
        history.some(
          (value) =>
            (typeof value === "string" && !!value.trim()) ||
            (typeof value === "number" && Number.isFinite(value) && value > 0),
        );
    }
    const revision = stored?.layoutRevision;
    const { interfaceMode, ...options } = stored ?? {};
    const fromClassic = interfaceMode === "classic";
    migrationRequired =
      (!!stored && Object.hasOwn(stored, "interfaceMode")) ||
      typeof stored?.sidebarCollapsed !== "boolean";
    return {
      ...DEFAULT_OPTIONS,
      ...options,
      language: normalizeLanguage(options.language),
      onboardingCompleted,
      ...(fromClassic || options.migratedFromClassic === true
        ? {
            migratedFromClassic: true,
          }
        : {}),
      sidebarCollapsed: !fromClassic && stored?.sidebarCollapsed === true,
      layoutRevision:
        typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
          ? revision
          : 0,
    };
  };
  const persistOptions = async (previous, patch, migrate = false) => {
    const next = {
      ...previous,
      ...patch,
      layoutRevision: previous.layoutRevision,
    };
    delete next.interfaceMode;
    next.sidebarCollapsed = next.sidebarCollapsed === true;
    if (patch.layoutPresets) {
      const { chatApps } = await getConfig();
      const { presets, activeId } = resolveLayoutPresets(next, chatApps);
      next.activeLayoutPresetId = activeId;
      next.layoutPresets = presets;
    }
    if (
      canonicalJson(next.layoutPresets) !== canonicalJson(previous.layoutPresets) ||
      next.activeLayoutPresetId !== previous.activeLayoutPresetId
    ) {
      next.layoutRevision++;
    }
    if (patch.layoutPresets) {
      delete next.chatAppIds;
      delete next.chatAppIdGroups;
    }
    if (canonicalJson(next) !== canonicalJson(previous) || (migrate && migrationRequired)) {
      await write(STORAGE_KEYS.options, next);
    }
    return next;
  };
  return {
    updateOptions: (patch) =>
      serialize(async () => {
        const previous = await readOptions();
        const defaults =
          !Object.keys(patch).length && needsWorkspaceDefaults(previous)
            ? workspaceDefaults(
                previous,
                (await getConfig()).chatApps,
                effectiveLanguage(previous.language),
              )
            : {};
        return persistOptions(
          previous,
          {
            ...defaults,
            ...patch,
          },
          true,
        );
      }),
    // 旧版本提交与当前布局完全相同时视作重复保存，避免误报冲突。
    saveLayout: (request) =>
      serialize(async () => {
        if (
          !request ||
          !Number.isSafeInteger(request.expectedRevision) ||
          request.expectedRevision < 0 ||
          !Array.isArray(request.patch?.layoutPresets) ||
          typeof request.patch.activeLayoutPresetId !== "string"
        )
          throw Error("Invalid layout save request");
        const previous = await readOptions();
        const { layoutPresets, activeLayoutPresetId } = request.patch;
        if (previous.layoutRevision !== request.expectedRevision) {
          const unchanged =
            canonicalJson(previous.layoutPresets) === canonicalJson(layoutPresets) &&
            previous.activeLayoutPresetId === activeLayoutPresetId;
          return { applied: unchanged, options: previous };
        }
        const options = await persistOptions(previous, { layoutPresets, activeLayoutPresetId });
        return { applied: true, options };
      }),
    // 外部链接指定的工作区可以单独打开，不改变用户原先激活的工作区。
    resolveExternalLayout: (request) =>
      serialize(async () => {
        if (!request || typeof request !== "object" || Array.isArray(request))
          throw Error(EXTERNAL_LAYOUT_ERRORS.invalidRequest);
        const previous = await readOptions();
        const { chatApps } = await getConfig();
        const platforms =
          request.platforms === undefined
            ? undefined
            : parseRequestedPlatforms(request.platforms, chatApps);
        const defaults = workspaceDefaults(
          previous,
          chatApps,
          effectiveLanguage(previous.language),
        );
        const { presets, activeId } = resolveLayoutPresets(
          {
            ...previous,
            ...defaults,
            language: effectiveLanguage(previous.language),
          },
          chatApps,
        );
        let presetId = activeId;
        if (platforms) {
          const match = findMatchingPreset(presets, activeId, platforms);
          if (match) presetId = match.id;
          else {
            if (platforms.length > PLATFORM_IDS.length) throw Error(COLUMN_LIMIT_ERROR);
            presetId = createId();
            presets.push({
              id: presetId,
              chatAppIdGroups: platforms.map((id) => [id]),
              columns: normalizeColumns(undefined, platforms.length),
            });
          }
        }
        const count = presets.find((preset) => preset.id === presetId).chatAppIdGroups.length;
        if (!count) throw Error(EXTERNAL_LAYOUT_ERRORS.layoutUnavailable);
        if (count > PLATFORM_IDS.length) throw Error(COLUMN_LIMIT_ERROR);
        return {
          options: await persistOptions(previous, {
            ...defaults,
            layoutPresets: presets,
            activeLayoutPresetId: activeId,
          }),
          presetId,
        };
      }),
  };
}

export { createOptionHandlers };
