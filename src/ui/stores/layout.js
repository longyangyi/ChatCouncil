import {
  DuplicatePresetNameError,
  EMPTY_LAYOUT,
  LayoutConflictError,
  LayoutReloadRequiredError,
  PAGE_INFO_TIMEOUT_MS,
  createConversationLayout,
  projectConversation,
  getSummaryLayout,
  isConversationPreset,
  matchesPreset,
  savedPresets,
  selectActiveChats,
  serializeConversationGroups,
  toConversationPreset,
  updateConversationPage,
} from "./layout-helpers.js";
import {
  Language,
  createChatGroup,
  createChatGroups,
  createChatInstance,
  createSerialQueue,
  getDefaultPlatformGroups,
  getPlatformIdGroups,
  isDefaultSummary,
  isPlatformHome,
  isWorkspaceNameTaken,
  normalizeColumnWeight,
  normalizeColumns,
  normalizeLayoutRevision,
  normalizeSummary,
  normalizeWorkspaceIdentity,
  normalizeWorkspaceLayout,
  resolveWorkspaces,
  sanitizeConversationUrl,
  syncColumnIds,
  uniqueWorkspaceName,
} from "../../shared/hub.js";
import { isSupportedPlatform } from "../../shared/five.js";
import { createId } from "../../shared/environment.js";
import { createConversationLinks } from "./conversation-links.js";
import { freshName } from "../workspace/conversationNames.js";

// 空间和已保存对话共用页面布局。revision 用于存储冲突检测，对话视图则维护自己的修订号。
export function createHubLayout(saveLayout, saveRecord) {
  let state = EMPTY_LAYOUT;
  let configs = [];
  let generation = 0;
  let revision = 0;
  let localActiveSelection = false;
  let savedPresetId = "";
  let previousWorkspaceId = "";
  const deletedConversations = new Set();
  let language = Language.English;
  let beforeLayoutChange;
  let pendingOptions;
  let reloadRequired = false;
  let onReloadRequired;
  let saving = false;
  let keepAlive = false;
  let lastSwitchOutcome = "fresh";
  let capturePages;
  let onSpaceUnloading;
  const links = createConversationLinks();
  // 旧记录可以包含多个标签或已移除的站点。这些记录的五站视图独立存放，
  // 未经转换的普通记录仍沿用原有的修订号检查。
  const projectedRecords = new Set();
  function updateConversation(record, groups, summary) {
    if (saveRecord && groups.length && !projectedRecords.has(record.id)) {
      return saveRecord(record, groups, summary);
    }
    projectedRecords.add(record.id);
    return links.saveView(record, groups, summary);
  }
  let conversationRevision = 0;
  let onConversationError;
  const listeners = new Set();
  const enqueue = createSerialQueue();
  const getRevision = () => (state.conversation ? conversationRevision : revision);
  const publish = (nextState) => {
    state = nextState;
    listeners.forEach((listener) => listener());
  };
  const requireReload = () => {
    reloadRequired ||
      ((reloadRequired = true),
      publish({
        ...state,
      }),
      onReloadRequired?.());
  };
  const ensureCurrent = () => {
    if (reloadRequired) throw (onReloadRequired?.(), new LayoutReloadRequiredError());
  };
  const flushPendingOptions = () => {
    const pending = pendingOptions;
    pendingOptions = undefined;
    pending &&
      normalizeLayoutRevision(pending.layoutRevision) > revision &&
      (state.conversation ? layout.syncSavedPresets(pending) : requireReload());
  };
  const checkPresetName = (name, presets, exceptId) => {
    if (
      isWorkspaceNameTaken(
        name,
        presets.filter((preset) => !isConversationPreset(preset)),
        exceptId,
      )
    )
      throw new DuplicatePresetNameError();
  };
  const resolveSavedPreset = (activeId, presets, switching = false) =>
    (localActiveSelection || !switching) && presets.some((preset) => preset.id === savedPresetId)
      ? savedPresetId
      : presets.some((preset) => preset.id === activeId)
        ? activeId
        : presets[0]?.id;

  // 将变更放入同一个队列。prepare 阶段允许取消，写入完成后的 commit 阶段等待页面完成切换。
  const commitLayout = (applyChange, { requiredRevision, onCommitted } = {}) => {
    const startGeneration = generation;
    const isCurrent = () => startGeneration === generation;
    return enqueue(async () => {
      if (
        (ensureCurrent(),
        !isCurrent() || (requiredRevision !== undefined && requiredRevision !== getRevision()))
      ) {
        if (requiredRevision !== undefined) throw new LayoutConflictError();
        return;
      }
      const change = applyChange(state);
      if (!change) return;
      const initialRevision = getRevision();
      const remainingIds = new Set(
        change.groups.flatMap((group) => group.chats.map((chat) => chat.instanceId)),
      );
      const switching = change.activePresetId !== state.activePresetId;
      const removingChats = state.groups.some((group) =>
        group.chats.some((chat) => !remainingIds.has(chat.instanceId)),
      );
      const needsConfirmation = switching || removingChats;
      const reason = change.reason ?? (switching ? "switch" : "edit");
      if (
        (needsConfirmation &&
          beforeLayoutChange &&
          !(await beforeLayoutChange({
            fromPresetId: state.activePresetId,
            toPresetId: change.activePresetId,
            reason,
            remote: reason === "remote",
            phase: "prepare",
          }))) ||
        !isCurrent()
      )
        return;
      if ((ensureCurrent(), initialRevision !== getRevision())) throw new LayoutConflictError();
      let conversation =
        change.conversation ??
        (change.activePresetId === state.activePresetId ? state.conversation : undefined);
      if (conversation && deletedConversations.has(conversation.id)) return;

      // 切换到已保存对话时，将对话当作临时空间展示，持久化时只保留普通空间。
      const workspaces = change.presets.filter((preset) => !isConversationPreset(preset));
      const activeChats = selectActiveChats(state, change.groups, change.focus);
      const presetsChanged = JSON.stringify(workspaces) !== JSON.stringify(savedPresets(state));
      const nextSavedId = resolveSavedPreset(
        change.activePresetId,
        workspaces,
        change.activePresetId !== state.activePresetId,
      );
      const transitions = prepareParkedSpaces(change, workspaces);
      // 保活时也保存离开的对话地址，便于刷新或重启后恢复。
      if (transitions.leaving && keepAlive) {
        void links.capture(transitions.leaving, capturePages, configs);
      }
      const unloading = transitions.leaving && !keepAlive ? [transitions.leaving] : [];
      if (
        (unloading.length && (await Promise.all(unloading.map((space) => unloadSpacePages(space)))),
        isCurrent())
      ) {
        ensureCurrent();
        saving = true;
        try {
          const persistLayout = presetsChanged || !conversation;
          const saveResult = persistLayout
            ? await saveLayout(
                {
                  layoutPresets: workspaces,
                  activeLayoutPresetId: nextSavedId,
                },
                revision,
              )
            : undefined;
          if (conversation && state.conversation?.id === conversation.id) {
            const conversationPreset = change.presets.find(
              (preset) => preset.id === change.activePresetId,
            );
            const serializedGroups = serializeConversationGroups(
              conversation,
              change.groups,
              conversationPreset,
              activeChats,
              configs,
            );
            JSON.stringify(serializedGroups) !== JSON.stringify(conversation.groups) &&
              (conversation = await updateConversation(conversation, serializedGroups));
          }
          if (!isCurrent() || (conversation && deletedConversations.has(conversation.id))) return;
          if (saveResult && !saveResult.applied)
            throw (requireReload(), new LayoutReloadRequiredError());
          if (needsConfirmation && beforeLayoutChange)
            for (;;) {
              const approved = beforeLayoutChange({
                fromPresetId: state.activePresetId,
                toPresetId: change.activePresetId,
                reason,
                remote: true,
                phase: "commit",
              });
              if (typeof approved == "boolean") {
                if (!approved)
                  throw Error("A committed layout change must wait until it is allowed");
                break;
              }
              if (!(await approved))
                throw Error("A committed layout change must wait until it is allowed");
              if (!isCurrent()) return;
            }
          const { activePresetId } = change;
          const presets = conversation
            ? [...workspaces, toConversationPreset(conversation)]
            : workspaces;
          let { groups } = change;
          persistLayout &&
            ((revision = saveResult ? saveResult.options.layoutRevision : revision + 1),
            (savedPresetId = saveResult ? saveResult.options.activeLayoutPresetId : nextSavedId));
          conversation && conversationRevision++;
          const activePreset = presets.find((preset) => preset.id === activePresetId);
          groups = syncColumnIds(groups, activePreset.columns);
          conversation || (previousWorkspaceId = activePresetId);
          change.outcome && (lastSwitchOutcome = change.outcome);
          publish({
            presets,
            activePresetId,
            groups,
            parked: transitions.parked,
            conversation,
            conversationSummary: conversation
              ? (change.conversationSummary ?? state.conversationSummary)
              : undefined,
            activeChats,
            fullscreenGroupId:
              change.exitFullscreen ||
              (state.fullscreenGroupId !== "summary" &&
                !groups.some((group) => group.groupId === state.fullscreenGroupId))
                ? undefined
                : state.fullscreenGroupId,
          });
          onCommitted?.();
        } finally {
          saving = false;
          flushPendingOptions();
        }
      }
    });
  };

  // 根据非空分组重建当前空间。已有列保留权重，新列采用之前各列的平均值。
  const withUpdatedGroups = (current, groups, overrides = {}) => {
    const nonempty = groups.filter((group) => group.chats.length > 0);
    const appIdGroups = getPlatformIdGroups(nonempty);
    const previousColumns =
      current.presets.find((preset) => preset.id === current.activePresetId).columns ?? [];
    const weights = new Map(previousColumns.map((column) => [column.id, column.weight]));
    const averageWeight = previousColumns.length
      ? previousColumns.reduce(
          (average, column, index) => average + (column.weight - average) / (index + 1),
          0,
        )
      : 1;
    const columns = nonempty.map((group) => ({
      id: group.columnId,
      weight: weights.get(group.columnId) ?? averageWeight,
    }));
    return {
      ...overrides,
      presets: current.presets.map((preset) =>
        preset.id === current.activePresetId
          ? {
              ...preset,
              chatAppIdGroups: appIdGroups,
              columns,
            }
          : preset,
      ),
      activePresetId: current.activePresetId,
      groups: nonempty,
    };
  };
  const updateGroup = (current, groupId, update) =>
    current.groups.map((group) => (group.groupId === groupId ? update(group) : group));
  const hasPlatform = (appId) =>
    isSupportedPlatform(appId) && configs.some((app) => app.id === appId);
  const availableIds = (ids, existing = []) =>
    [...new Set(ids)].filter((id) => hasPlatform(id) && !existing.includes(id));

  const unloadSpacePages = async (space) => {
    const { presetId } = space;
    let timer;
    const notifyUnload = Promise.race([
      Promise.resolve(onSpaceUnloading?.(presetId)).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, PAGE_INFO_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    await Promise.all([notifyUnload, links.capture(space, capturePages, configs)]);
  };
  const restoreSpace = (preset) =>
    links.restore(preset.id, createChatGroups(preset.chatAppIdGroups, preset.columns), configs);
  const findParkedSpace = (preset) =>
    keepAlive
      ? state.parked.find(
          (parked) => parked.presetId === preset.id && matchesPreset(parked, [preset], ""),
        )
      : undefined;

  // 仅保留与最新预设匹配的后台空间。离开的空间另行返回，便于关闭保活时捕获地址。
  const prepareParkedSpaces = (change, presets) => {
    const switching = change.activePresetId !== state.activePresetId;
    const parked = keepAlive
      ? state.parked.filter((space) => matchesPreset(space, presets, change.activePresetId))
      : [];
    const leaving =
      switching &&
      !state.conversation &&
      presets.some((preset) => preset.id === state.activePresetId)
        ? {
            presetId: state.activePresetId,
            groups: state.groups,
            activeChats: state.activeChats,
            usedAt: Date.now(),
          }
        : undefined;
    keepAlive && leaving && parked.push(leaving);
    parked.sort((left, right) => left.usedAt - right.usedAt);
    return {
      parked,
      leaving,
    };
  };
  const prepareSwitch = (presets, activePresetId, reason = "switch") => {
    const activePreset = presets.find((preset) => preset.id === activePresetId);
    const parked = findParkedSpace(activePreset);
    const { groups, focus } = parked
      ? { groups: parked.groups, focus: parked.activeChats }
      : restoreSpace(activePreset);
    return {
      presets,
      activePresetId,
      groups,
      outcome: parked
        ? "kept"
        : groups.some((group) => group.chats.some((chat) => chat.initialUrl))
          ? "url_restored"
          : "fresh",
      focus,
      exitFullscreen: true,
      reason,
    };
  };
  // 只复制布局，不复制站点链接和运行时实例。旧版已保存对话中失效的平台会被跳过。
  function blankConversation(source, existing) {
    const { chatAppIdGroups, columns } = normalizeWorkspaceLayout(
      source,
      configs,
      getDefaultPlatformGroups(language, configs),
    );
    return {
      id: createId(),
      name: freshName(existing, language),
      chatAppIdGroups,
      columns: columns.map(({ weight }) => ({ id: createId(), weight })),
    };
  }
  const layout = {
    loadConversationLinks: links.load,
    captureConversationLinks() {
      if (state.conversation || !state.activePresetId || reloadRequired) return Promise.resolve();
      return links.capture(
        {
          presetId: state.activePresetId,
          groups: state.groups,
          activeChats: state.activeChats,
        },
        capturePages,
        configs,
      );
    },
    getState: () => state,
    getRevision,
    isReloadRequired: () => reloadRequired,
    setOnReloadRequired(handler) {
      onReloadRequired = handler;
      return () => {
        onReloadRequired === handler && (onReloadRequired = undefined);
      };
    },
    setConversationErrorHandler(handler) {
      onConversationError = handler;
      return () => {
        onConversationError === handler && (onConversationError = undefined);
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setKeepAlive(enabled) {
      return keepAlive === enabled || ((keepAlive = enabled), enabled)
        ? Promise.resolve()
        : enqueue(async () => {
            if (keepAlive) return;
            const parked = state.parked;
            await Promise.all(parked.map((space) => unloadSpacePages(space)));
            !keepAlive &&
              state.parked.length &&
              publish({
                ...state,
                parked: [],
              });
          });
    },
    unloadSpace: (presetId) =>
      enqueue(async () => {
        const parked = state.parked.find((space) => space.presetId === presetId);
        parked &&
          (await unloadSpacePages(parked),
          publish({
            ...state,
            parked: state.parked.filter((space) => space.presetId !== presetId),
          }));
      }),
    getLastSwitchOutcome: () => lastSwitchOutcome,
    isParked: (instanceId) =>
      state.parked.some((space) =>
        space.groups.some((group) => group.chats.some((chat) => chat.instanceId === instanceId)),
      ),
    setSpaceUnloading(handler) {
      onSpaceUnloading = handler;
      return () => {
        onSpaceUnloading === handler && (onSpaceUnloading = undefined);
      };
    },
    setPageCapture(handler) {
      capturePages = handler;
      return () => {
        capturePages === handler && (capturePages = undefined);
      };
    },
    setBeforeSwitch(handler) {
      beforeLayoutChange = handler;
      return () => {
        beforeLayoutChange === handler && (beforeLayoutChange = undefined);
      };
    },
    initialize(options, platforms, preferences) {
      generation++;
      reloadRequired = false;
      pendingOptions = undefined;
      revision = normalizeLayoutRevision(options.layoutRevision);
      language = options.language;
      configs = platforms.filter((app) => isSupportedPlatform(app.id));
      const { presets, activeId } = resolveWorkspaces(options, configs);
      savedPresetId = activeId;
      preferences?.localActiveSelection !== undefined &&
        (localActiveSelection = preferences.localActiveSelection);
      const preferredId = preferences?.activePresetId ?? state.activePresetId;
      const selectedId =
        preferredId && presets.some((preset) => preset.id === preferredId) ? preferredId : activeId;
      const selectedPreset = presets.find((preset) => preset.id === selectedId);
      previousWorkspaceId = selectedId;
      const canReuse =
        selectedId === state.activePresetId &&
        JSON.stringify(getPlatformIdGroups(state.groups)) ===
          JSON.stringify(selectedPreset.chatAppIdGroups);
      const { groups, focus } = canReuse
        ? { groups: syncColumnIds(state.groups, selectedPreset.columns) }
        : restoreSpace(selectedPreset);
      publish({
        presets,
        activePresetId: selectedId,
        groups,
        parked: canReuse
          ? state.parked.filter((space) => matchesPreset(space, presets, selectedId))
          : [],
        activeChats: selectActiveChats(canReuse ? state : EMPTY_LAYOUT, groups, focus),
        fullscreenGroupId: canReuse ? state.fullscreenGroupId : undefined,
      });
    },

    // 保存过程中收到的存储通知可能来自其他窗口，留到本次提交结束后再处理。
    syncSavedPresets(options) {
      const nextRevision = normalizeLayoutRevision(options.layoutRevision);
      if (nextRevision <= revision || !Array.isArray(options.layoutPresets)) return false;
      if (state.conversation && !saving) {
        const resolved = resolveWorkspaces(
          {
            ...options,
            language,
          },
          configs,
        );
        revision = nextRevision;
        savedPresetId = resolved.activeId;
        publish({
          ...state,
          presets: [...resolved.presets, toConversationPreset(state.conversation)],
        });
        return false;
      }
      saving
        ? (!pendingOptions ||
            nextRevision > normalizeLayoutRevision(pendingOptions.layoutRevision)) &&
          (pendingOptions = options)
        : requireReload();
      return false;
    },
    save: () =>
      enqueue(async () => {
        if (!state.conversation) {
          ensureCurrent();
          saving = true;
          try {
            const result = await saveLayout(
              {
                layoutPresets: state.presets,
                activeLayoutPresetId: resolveSavedPreset(state.activePresetId, state.presets),
              },
              revision,
            );
            result && !result.applied
              ? requireReload()
              : ((revision = result ? result.options.layoutRevision : revision + 1),
                result && (savedPresetId = result.options.activeLayoutPresetId));
          } finally {
            saving = false;
            flushPendingOptions();
          }
        }
      }),
    updateConfigs(platforms, locale) {
      return reloadRequired
        ? Promise.resolve()
        : ((configs = platforms.filter((app) => isSupportedPlatform(app.id))),
          commitLayout((current) => {
            const platformIds = new Set(configs.map((app) => app.id));
            const groups = current.conversation
              ? current.groups
              : current.groups
                  .map((group) => ({
                    ...group,
                    chats: group.chats.filter((chat) => platformIds.has(chat.appId)),
                  }))
                  .filter((group) => group.chats.length > 0);
            const presets = current.presets.map((preset) =>
              isConversationPreset(preset)
                ? preset
                : {
                    ...preset,
                    ...normalizeWorkspaceLayout(
                      preset,
                      configs,
                      getDefaultPlatformGroups(locale, configs),
                    ),
                  },
            );
            if (
              JSON.stringify(presets) === JSON.stringify(current.presets) &&
              groups.length === current.groups.length &&
              groups.every(
                (group, index) => group.chats.length === current.groups[index].chats.length,
              )
            )
              return null;
            const activePreset = presets.find((preset) => preset.id === current.activePresetId);
            return {
              reason: "remote",
              presets,
              activePresetId: current.activePresetId,
              groups: groups.length
                ? groups
                : createChatGroups(activePreset.chatAppIdGroups, activePreset.columns),
            };
          }));
    },
    switchPreset: (presetId) =>
      commitLayout((current) =>
        presetId !== current.activePresetId &&
        current.presets.some((preset) => preset.id === presetId)
          ? prepareSwitch(current.presets, presetId)
          : null,
      ),
    switchPresetAt: (index) => {
      const preset = savedPresets(state)[index];
      return preset ? layout.switchPreset(preset.id) : Promise.resolve();
    },
    createConversation: () =>
      commitLayout((current) => {
        const original = current.presets.find((preset) => preset.id === current.activePresetId);
        if (!original) return null;
        const existing = savedPresets(current);
        const fresh = blankConversation(original, existing);
        const change = prepareSwitch([fresh, ...existing], fresh.id, "create");
        // 同一列有多个平台时，沿用当前选中项的位置，但不能复用旧标签的会话。
        const selected = current.groups.flatMap((group) => {
          const chats = group.chats.filter((chat) => hasPlatform(chat.appId));
          return chats.length
            ? [chats.findIndex((chat) => chat.instanceId === current.activeChats[group.groupId])]
            : [];
        });
        change.focus = Object.fromEntries(
          change.groups.map((group, index) => [
            group.groupId,
            group.chats[selected[index]]?.instanceId,
          ]),
        );
        return change;
      }),
    addPreset: (locale) =>
      commitLayout((current) => {
        const appIdGroups = getDefaultPlatformGroups(locale, configs);
        const preset = {
          id: createId(),
          chatAppIdGroups: appIdGroups,
          columns: normalizeColumns(undefined, appIdGroups.length),
        };
        return prepareSwitch([...current.presets, preset], preset.id, "create");
      }),
    createPreset: (appIds, identity = {}) =>
      commitLayout((current) => {
        checkPresetName(identity.name, current.presets);
        const validIds = availableIds(appIds);
        if (!validIds.length) throw Error("No valid chat platforms selected");
        const appIdGroups = validIds.map((appId) => [appId]);
        const preset = {
          id: createId(),
          ...normalizeWorkspaceIdentity(identity),
          chatAppIdGroups: appIdGroups,
          columns: normalizeColumns(undefined, appIdGroups.length),
        };
        return prepareSwitch([...current.presets, preset], preset.id, "create");
      }),
    updatePreset: (presetId, patch) =>
      commitLayout((current) => {
        const existing = current.presets.find((preset) => preset.id === presetId);
        if (!existing) return null;
        const { name, icon, ...rest } = existing;
        const updated = {
          ...rest,
          ...normalizeWorkspaceIdentity({
            name: Object.hasOwn(patch, "name") ? patch.name : name,
            icon: Object.hasOwn(patch, "icon") ? patch.icon : icon,
          }),
        };
        checkPresetName(updated.name, current.presets, presetId);
        return JSON.stringify(existing) === JSON.stringify(updated)
          ? null
          : {
              presets: current.presets.map((preset) => (preset.id === presetId ? updated : preset)),
              activePresetId: current.activePresetId,
              groups: current.groups,
            };
      }),
    duplicatePreset: (presetId) =>
      commitLayout((current) => {
        const original = current.presets.find((preset) => preset.id === presetId);
        if (!original) return null;
        const duplicate = {
          id: createId(),
          ...normalizeWorkspaceIdentity(original),
          ...(original.name
            ? {
                name: uniqueWorkspaceName(original.name, savedPresets(current)),
              }
            : {}),
          chatAppIdGroups: original.chatAppIdGroups.map((ids) => [...ids]),
          columns: original.columns.map((column) => ({
            id: createId(),
            weight: column.weight,
          })),
        };
        if (original.summary) {
          const { placement } = original.summary;
          const columnIndex =
            placement.kind === "tab"
              ? original.columns.findIndex((column) => column.id === placement.columnId)
              : -1;
          duplicate.summary =
            placement.kind === "tab"
              ? normalizeSummary(
                  {
                    ...original.summary,
                    placement: {
                      ...placement,
                      columnId: duplicate.columns[columnIndex]?.id,
                    },
                  },
                  duplicate.columns.map((column) => column.id),
                )
              : {
                  ...original.summary,
                };
        }
        const presets = current.presets.slice();
        presets.splice(presets.indexOf(original) + 1, 0, duplicate);
        return prepareSwitch(presets, duplicate.id, "duplicate");
      }),
    movePreset: (presetId, direction) =>
      commitLayout((current) => {
        const fromIndex = current.presets.findIndex((preset) => preset.id === presetId);
        const toIndex = fromIndex + (direction === "up" ? -1 : 1);
        if (fromIndex < 0 || toIndex < 0 || toIndex >= current.presets.length) return null;
        const presets = current.presets.slice();
        [presets[fromIndex], presets[toIndex]] = [presets[toIndex], presets[fromIndex]];
        return {
          presets,
          activePresetId: current.activePresetId,
          groups: current.groups,
        };
      }),
    reorderPresets: (sourceId, targetId, requiredRevision) =>
      commitLayout(
        (current) => {
          const fromIndex = current.presets.findIndex((preset) => preset.id === sourceId);
          const toIndex = current.presets.findIndex((preset) => preset.id === targetId);
          if (fromIndex < 0 || toIndex < 0) throw new LayoutConflictError();
          if (fromIndex === toIndex) return null;
          const presets = current.presets.slice();
          presets.splice(toIndex, 0, presets.splice(fromIndex, 1)[0]);
          return {
            presets,
            activePresetId: current.activePresetId,
            groups: current.groups,
          };
        },
        {
          requiredRevision,
        },
      ),
    resizeColumns: (presetId, nextWeights, requiredRevision) => {
      const weights = {
        ...nextWeights,
      };
      return commitLayout(
        (current) => {
          if (presetId !== current.activePresetId) throw new LayoutConflictError();
          const activePreset = current.presets.find((preset) => preset.id === presetId);
          const columnIds = new Set(activePreset.columns.map((column) => column.id));
          const entries = Object.entries(weights);
          if (
            !Number.isSafeInteger(requiredRevision) ||
            requiredRevision < 0 ||
            entries.some(
              ([columnId, weight]) =>
                !columnIds.has(columnId) || !Number.isFinite(weight) || weight <= 0,
            )
          )
            throw new LayoutConflictError();
          const columns = activePreset.columns.map((column) =>
            Object.hasOwn(weights, column.id)
              ? {
                  ...column,
                  weight: normalizeColumnWeight(weights[column.id]),
                }
              : column,
          );
          return columns.every(
            (column, index) => column.weight === activePreset.columns[index].weight,
          )
            ? null
            : {
                presets: current.presets.map((preset) =>
                  preset.id === presetId
                    ? {
                        ...preset,
                        columns,
                      }
                    : preset,
                ),
                activePresetId: current.activePresetId,
                groups: current.groups,
              };
        },
        {
          requiredRevision,
        },
      );
    },
    resetColumnWidths: () => {
      const activePreset = state.presets.find((preset) => preset.id === state.activePresetId);
      return activePreset
        ? layout.resizeColumns(
            activePreset.id,
            Object.fromEntries(activePreset.columns.map((column) => [column.id, 1])),
            getRevision(),
          )
        : Promise.resolve();
    },
    deletePreset: async (presetId) => {
      let deleted = false;
      await commitLayout(
        (current) => {
          const preset = savedPresets(current).find((item) => item.id === presetId);
          if (!preset) return null;
          const remaining = current.presets.filter((item) => item.id !== presetId);
          // 删除最后一个普通布局时，原子替换为同平台的空白对话，避免留下不可用的空网格。
          if (!remaining.some((item) => !isConversationPreset(item))) {
            remaining.unshift(blankConversation(preset, []));
          }
          return current.activePresetId === presetId
            ? prepareSwitch(remaining, remaining[0].id, "delete")
            : {
                presets: remaining,
                activePresetId: current.activePresetId,
                groups: current.groups,
              };
        },
        {
          onCommitted: () => {
            deleted = true;
          },
        },
      );
      if (deleted) await links.forget(presetId);
    },
    addChat: (appId) => layout.addGroup([appId]),
    replaceChat: (instanceId, appId) =>
      commitLayout((current) => {
        if (!availableIds([appId], getPlatformIdGroups(current.groups).flat()).length) return null;
        const target = current.groups.find((group) =>
          group.chats.some((chat) => chat.instanceId === instanceId),
        );
        const original = target?.chats.find((chat) => chat.instanceId === instanceId);
        if (!target || !original || original.appId === appId) return null;
        const replacement = createChatInstance(appId);
        return withUpdatedGroups(
          current,
          updateGroup(current, target.groupId, (group) => ({
            ...group,
            chats: group.chats.map((chat) => (chat === original ? replacement : chat)),
          })),
          {
            focus: {
              [target.groupId]: replacement.instanceId,
            },
          },
        );
      }),
    removeChat: (instanceId) =>
      commitLayout((current) => {
        const groups = current.groups.map((group) => ({
          ...group,
          chats: group.chats.filter((chat) => chat.instanceId !== instanceId),
        }));
        return groups.some(
          (group, index) => group.chats.length !== current.groups[index].chats.length,
        )
          ? withUpdatedGroups(current, groups)
          : null;
      }),
    closeOtherChats: (groupId, instanceId) =>
      commitLayout((current) => {
        const target = current.groups.find((group) => group.groupId === groupId);
        const retained = target?.chats.find((chat) => chat.instanceId === instanceId);
        return !target || !retained || target.chats.length <= 1
          ? null
          : withUpdatedGroups(
              current,
              updateGroup(current, groupId, (group) => ({
                ...group,
                chats: [retained],
              })),
              {
                focus: {
                  [groupId]: instanceId,
                },
              },
            );
      }),
    reorderChats: (groupId, sourceId, targetId, requiredRevision) =>
      commitLayout(
        (current) => {
          const target = current.groups.find((group) => group.groupId === groupId);
          if (!target) return null;
          const fromIndex = target.chats.findIndex((chat) => chat.instanceId === sourceId);
          const toIndex = target.chats.findIndex((chat) => chat.instanceId === targetId);
          if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return null;
          const chats = target.chats.slice();
          chats.splice(toIndex, 0, ...chats.splice(fromIndex, 1));
          return withUpdatedGroups(
            current,
            updateGroup(current, groupId, (group) => ({
              ...group,
              chats,
            })),
          );
        },
        {
          requiredRevision,
        },
      ),
    // 一个站点占一列，旧拖动接口改为整列排序，不能重新合并成多标签。
    moveChat: (instanceId, targetGroupId, _beforeId, requiredRevision) => {
      const source = layout.findGroupOf(instanceId);
      return source
        ? layout.reorderGroups(source.groupId, targetGroupId, requiredRevision)
        : Promise.resolve();
    },
    addGroup: (appIds, presetId = state.activePresetId) =>
      commitLayout((current) => {
        if (current.activePresetId !== presetId) return null;
        const validIds = availableIds(appIds, getPlatformIdGroups(current.groups).flat());
        if (!validIds.length) return null;
        return withUpdatedGroups(
          current,
          [...current.groups, ...validIds.map((id) => createChatGroup([id]))],
          {
            exitFullscreen: true,
          },
        );
      }),
    addGroupToPreset: (appIds, presetId) =>
      commitLayout((current) => {
        const target = current.presets.find((preset) => preset.id === presetId);
        if (!target) throw new LayoutConflictError();
        const validIds = availableIds(appIds, target.chatAppIdGroups.flat());
        if (!validIds.length) return null;
        if (current.activePresetId === presetId)
          return withUpdatedGroups(
            current,
            [...current.groups, ...validIds.map((id) => createChatGroup([id]))],
            {
              exitFullscreen: true,
            },
          );
        const appIdGroups = [...target.chatAppIdGroups, ...validIds.map((id) => [id])];
        const columns = normalizeColumns(target.columns, appIdGroups.length);
        return {
          presets: current.presets.map((preset) =>
            preset.id === presetId
              ? {
                  ...preset,
                  chatAppIdGroups: appIdGroups,
                  columns,
                }
              : preset,
          ),
          activePresetId: current.activePresetId,
          groups: current.groups,
        };
      }),
    removeGroup: (groupId, expectedIds) => {
      const expected = expectedIds && new Set(expectedIds);
      return commitLayout((current) => {
        const target = current.groups.find((group) => group.groupId === groupId);
        if (
          expected &&
          (!target ||
            target.chats.length !== expected.size ||
            target.chats.some((chat) => !expected.has(chat.instanceId)))
        )
          throw new LayoutConflictError();
        return target
          ? withUpdatedGroups(
              current,
              current.groups.filter((group) => group.groupId !== groupId),
              {
                exitFullscreen: true,
              },
            )
          : null;
      });
    },
    reorderGroups: (sourceId, targetId, requiredRevision) =>
      commitLayout(
        (current) => {
          const fromIndex = current.groups.findIndex((group) => group.groupId === sourceId);
          const toIndex = current.groups.findIndex((group) => group.groupId === targetId);
          if (fromIndex < 0 || toIndex < 0) throw new LayoutConflictError();
          if (fromIndex === toIndex) return null;
          const groups = current.groups.slice();
          groups.splice(toIndex, 0, groups.splice(fromIndex, 1)[0]);
          return withUpdatedGroups(current, groups);
        },
        {
          requiredRevision,
        },
      ),
    moveGroup: (groupId, direction) =>
      commitLayout((current) => {
        const fromIndex = current.groups.findIndex((group) => group.groupId === groupId);
        const toIndex = fromIndex + (direction === "left" ? -1 : 1);
        if (fromIndex < 0 || toIndex < 0 || toIndex >= current.groups.length) return null;
        const groups = current.groups.slice();
        [groups[fromIndex], groups[toIndex]] = [groups[toIndex], groups[fromIndex]];
        return withUpdatedGroups(current, groups, {
          exitFullscreen: true,
        });
      }),
    setActiveChat(groupId, instanceId) {
      state.groups
        .find((group) => group.groupId === groupId)
        ?.chats.some((chat) => chat.instanceId === instanceId) &&
        state.activeChats[groupId] !== instanceId &&
        (publish({
          ...state,
          activeChats: {
            ...state.activeChats,
            [groupId]: instanceId,
          },
        }),
        state.conversation &&
          layout.saveConversationView().catch((error) => onConversationError?.(error)));
    },
    setFullscreen(groupId) {
      groupId !== state.fullscreenGroupId &&
        (!groupId ||
          state.groups.some((group) => group.groupId === groupId) ||
          (groupId === "summary" && getSummaryLayout(state).open)) &&
        publish({
          ...state,
          fullscreenGroupId: groupId,
        });
    },
    setSummary: (update, requiredRevision) => {
      if (state.conversation) {
        const previous = getSummaryLayout(state);
        const next = normalizeSummary(
          update(previous),
          state.groups.map((group) => group.columnId),
        );
        JSON.stringify(next) === JSON.stringify(previous) ||
          publish({
            ...state,
            conversationSummary: next,
            fullscreenGroupId:
              !next.open && state.fullscreenGroupId === "summary"
                ? undefined
                : state.fullscreenGroupId,
          });
        return Promise.resolve();
      }
      return commitLayout(
        (current) => {
          const columnIds = current.groups.map((group) => group.columnId);
          const activePreset = current.presets.find(
            (preset) => preset.id === current.activePresetId,
          );
          if (!activePreset) return null;
          const previous = normalizeSummary(activePreset.summary, columnIds);
          const next = normalizeSummary(update(previous), columnIds);
          if (JSON.stringify(next) === JSON.stringify(previous)) return null;
          const { summary, ...rest } = activePreset;
          const updated = isDefaultSummary(next)
            ? rest
            : {
                ...rest,
                summary: next,
              };
          return {
            presets: current.presets.map((preset) =>
              preset.id === activePreset.id ? updated : preset,
            ),
            activePresetId: current.activePresetId,
            groups: current.groups,
            exitFullscreen: !next.open && current.fullscreenGroupId === "summary",
          };
        },
        requiredRevision === undefined
          ? {}
          : {
              requiredRevision,
            },
      );
    },
    findGroupOf: (instanceId) =>
      state.groups.find((group) => group.chats.some((chat) => chat.instanceId === instanceId)),

    // 进入已保存对话时沿用当前总结面板设置。已有总结的对话会自动打开该面板。
    openConversation: async (record, force = false) => {
      const stored = await links.loadView(record);
      const conversation = projectConversation(stored, configs);
      if (
        stored !== record ||
        JSON.stringify(conversation.groups) !== JSON.stringify(record.groups)
      )
        projectedRecords.add(record.id);
      let committed = false;
      return commitLayout(
        (current) => {
          if (
            deletedConversations.has(conversation.id) ||
            (current.conversation?.id === conversation.id && !force)
          )
            return null;
          const { preset, groups, focus } = createConversationLayout(conversation);
          const previousSummary = current.conversation
            ? current.conversationSummary
            : current.presets.find((candidate) => candidate.id === current.activePresetId)?.summary;
          const normalized = normalizeSummary(previousSummary, []);
          const conversationSummary = conversation.summary
            ? {
                ...normalized,
                open: true,
              }
            : normalized;
          return {
            presets: [...savedPresets(current), preset],
            activePresetId: preset.id,
            groups,
            focus,
            conversation,
            conversationSummary,
          };
        },
        {
          onCommitted: () => {
            committed = true;
          },
        },
      ).then(() => committed);
    },
    exitConversation: () =>
      commitLayout((current) => {
        if (!current.conversation) return null;
        const groups = current.groups
          .map((group) => ({
            ...group,
            chats: group.chats.filter((chat) => hasPlatform(chat.appId)),
          }))
          .filter((group) => group.chats.length > 0);
        const appIdGroups = groups.length
          ? getPlatformIdGroups(groups)
          : getDefaultPlatformGroups(language, configs);
        const presets = savedPresets(current);
        let target = presets.find(
          (preset) => JSON.stringify(preset.chatAppIdGroups) === JSON.stringify(appIdGroups),
        );
        if (!target) {
          const activePreset = current.presets.find(
            (preset) => preset.id === current.activePresetId,
          );
          target = {
            id: createId(),
            chatAppIdGroups: appIdGroups,
            columns: appIdGroups.map((ids, index) => ({
              id: createId(),
              weight:
                activePreset.columns?.find((column) => column.id === groups[index]?.columnId)
                  ?.weight ?? 1,
            })),
          };
          presets.push(target);
        }
        return {
          presets,
          activePresetId: target.id,
          groups: groups.length
            ? groups.map((group, index) => ({
                ...group,
                columnId: target.columns[index].id,
                chats: group.chats.map(({ entryId, initialUrl, ...chat }) => chat),
              }))
            : createChatGroups(target.chatAppIdGroups, target.columns),
        };
      }),
    removeConversation(conversationId) {
      deletedConversations.add(conversationId);
      projectedRecords.delete(conversationId);
      void links.forgetView(conversationId).catch(() => onConversationError?.());
      const startGeneration = generation;
      return enqueue(async () => {
        for (;;) {
          if (startGeneration !== generation || state.conversation?.id !== conversationId) return;
          const presets = savedPresets(state);
          const target =
            presets.find((preset) => preset.id === previousWorkspaceId) ??
            presets.find((preset) => preset.id === savedPresetId) ??
            presets[0];
          if (!target) return;
          const approved =
            beforeLayoutChange?.({
              fromPresetId: state.activePresetId,
              toPresetId: target.id,
              reason: "remote",
              remote: true,
              phase: "commit",
            }) ?? true;
          if (typeof approved != "boolean") {
            if (!(await approved))
              throw Error("A deleted conversation must wait until switching is allowed");
            continue;
          }
          if (!approved) throw Error("A deleted conversation must wait until switching is allowed");
          const parked = findParkedSpace(target);
          const { groups, focus } = parked
            ? { groups: parked.groups, focus: parked.activeChats }
            : restoreSpace(target);
          previousWorkspaceId = target.id;
          publish({
            presets,
            activePresetId: target.id,
            groups,
            parked: state.parked.filter((space) => matchesPreset(space, presets, target.id)),
            activeChats: selectActiveChats(EMPTY_LAYOUT, groups, focus),
          });
          return;
        }
      });
    },
    syncConversationMetadata(record) {
      if (
        state.conversation?.id !== record.id ||
        deletedConversations.has(record.id) ||
        (state.conversation.name === record.name && state.conversation.revision === record.revision)
      )
        return;
      const conversation = { ...state.conversation, name: record.name, revision: record.revision };
      publish({
        ...state,
        conversation,
        presets: [...savedPresets(state), toConversationPreset(conversation)],
      });
    },
    saveConversationView: () =>
      commitLayout((current) =>
        current.conversation
          ? {
              presets: current.presets,
              activePresetId: current.activePresetId,
              groups: current.groups,
            }
          : null,
      ),
    updateConversationSummary: (conversationId, payload) =>
      enqueue(async () => {
        const { appId, info, participants } = payload;
        if (info.ready === false || info.persist === false) return;
        const conversation = state.conversation;
        if (
          !conversation ||
          deletedConversations.has(conversation.id) ||
          conversation.id !== conversationId ||
          !updateConversation
        )
          return;
        const config = configs.find((app) => app.id === appId);
        const href = config && sanitizeConversationUrl(info.href, config);
        if (!href || isPlatformHome(href, config) || typeof info.title != "string") return;
        const summary = {
          appId,
          url: href,
          title: info.title.slice(0, 2048),
          ...(participants
            ? {
                participants,
              }
            : {}),
        };
        if (JSON.stringify(summary) === JSON.stringify(conversation.summary)) return;
        const updated = await updateConversation(conversation, conversation.groups, summary);
        state.conversation?.id === conversation.id &&
          !deletedConversations.has(conversation.id) &&
          publish({
            ...state,
            conversation: updated,
            presets: [...savedPresets(state), toConversationPreset(updated)],
          });
      }),
    updateConversationPage: (conversationId, instanceId, pageInfo) =>
      enqueue(async () => {
        if (pageInfo.ready === false || pageInfo.persist === false) return;
        const conversation = state.conversation;
        if (
          !conversation ||
          deletedConversations.has(conversation.id) ||
          conversation.id !== conversationId ||
          !updateConversation
        )
          return;
        const groups = updateConversationPage(
          conversation,
          state.groups,
          configs,
          instanceId,
          pageInfo,
        );
        if (!groups) return;
        const updated = await updateConversation(conversation, groups);
        state.conversation?.id === conversation.id &&
          !deletedConversations.has(conversation.id) &&
          publish({
            ...state,
            conversation: updated,
            presets: [...savedPresets(state), toConversationPreset(updated)],
          });
      }),
  };
  return layout;
}
