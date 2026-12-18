import { createOptionsStore } from "../stores/options.js";
import { createConversationStore } from "../stores/conversations.js";
import { createShortcutStore } from "../stores/shortcuts.js";
import { createHubLayout } from "../stores/layout.js";
import { createChatRegistry } from "../stores/registry.js";
import { createChatStatus } from "../stores/status.js";
import { createHubTasks } from "../stores/tasks.js";
import { createConfigStore } from "../../shared/config/store.js";
import { createSendObserver } from "../dispatch/metrics.js";
import { watchReadiness } from "../dispatch/readiness.js";
import { createBroadcast } from "../dispatch/broadcast.js";
import { createDeferredDispatcher } from "../dispatch/deferred.js";

// 应用层负责连接持久化、工作区、页面注册表和发送队列。视图由 createHub 单独注入。
function createApplication({
  storage,
  commands,
  builtin,
  metadata,
  serializeFiles,
  onSendResult,
  onSendBatch,
  onPanelReadiness,
}) {
  const optionsStore = createOptionsStore({
    storage,
    commands,
  });
  const conversationStore = createConversationStore({
    storage,
    commands,
  });
  const shortcutStore = createShortcutStore({
    storage,
  });
  const hubLayout = createHubLayout(optionsStore.saveLayout, conversationStore.update);
  const chatRegistry = createChatRegistry();
  chatRegistry.setHidden((instanceId) => hubLayout.isParked(instanceId));

  // 页面未就绪或仍处于登录流程时，跳过该页面的地址快照。
  hubLayout.setPageCapture(async (instanceIds) => {
    const entries = await Promise.all(
      instanceIds.map(async (instanceId) => {
        const pageInfo = await chatRegistry
          .get(instanceId)
          ?.getPageInfo?.()
          .catch(() => null);
        return [
          instanceId,
          (pageInfo &&
            pageInfo.ready !== false &&
            pageInfo.persist !== false &&
            !pageInfo.gate &&
            pageInfo.href) ||
            undefined,
        ];
      }),
    );
    return Object.fromEntries(entries);
  });
  const chatStatus = createChatStatus();
  const hubTasks = createHubTasks();
  const configRepository = createConfigStore({
    builtin,
    configRuntimeVersion: metadata.configRuntimeVersion,
  });
  const config = configRepository.getBuiltinConfig();
  const builtinIds = config.chatApps.map((app) => app.id);
  const platformTelemetryId = async (appId) => (builtinIds.includes(appId) ? appId : "other");
  const observeSend = createSendObserver({
    status: chatStatus,
    onResult: onSendResult,
    readConfig: async () => ({ version: config.version, builtinIds, customIds: [] }),
  });
  watchReadiness({
    status: chatStatus,
    registry: chatRegistry,
    onEvent: ({ app_id, ...metrics }) =>
      void platformTelemetryId(app_id)
        .then((platform_id) => onPanelReadiness?.({ ...metrics, platform_id }))
        .catch(() => {}),
  });
  const broadcast = createBroadcast({
    observeSend,
    onBatch: onSendBatch,
    registry: chatRegistry,
    isTargetUnready: chatStatus.isUnready,
    tasks: hubTasks,
    serializeFiles,
    isTargetActive: (instanceId) => {
      const layout = hubLayout.getState();
      return layout.activePresetId
        ? layout.groups.some((group) =>
            group.chats.some((chat) => chat.instanceId === instanceId),
          ) || hubLayout.isParked(instanceId)
        : !!chatRegistry.get(instanceId);
    },
    subscribeTargets: (listener) => {
      const unsubscribeLayout = hubLayout.subscribe(listener);
      const unsubscribeRegistry = chatRegistry.subscribe(listener);
      return () => {
        unsubscribeLayout();
        unsubscribeRegistry();
      };
    },
  });

  // 外部调用可能早于平台页面就绪。
  const startExternalDispatch = createDeferredDispatcher({
    observeSend,
    onBatch: onSendBatch,
    registry: chatRegistry,
    status: chatStatus,
  });
  return {
    metadata,
    optionsStore,
    conversationStore,
    shortcutStore,
    hubLayout,
    chatRegistry,
    chatStatus,
    hubTasks,
    broadcast,
    startExternalDispatch,
    configRepository,
    configService: { initializeConfigs: () => commands.request("initializeConfigs", {}) },
    platformTelemetryId,
  };
}
export function createHub({
  client,
  createPresentation,
  builtin,
  serializeFiles,
  onSendResult,
  onSendBatch,
  onPanelReadiness,
}) {
  const application = createApplication({
    storage: client.storage,
    commands: client.commands,
    metadata: client.metadata,
    builtin,
    serializeFiles,
    onSendResult,
    onSendBatch,
    onPanelReadiness,
  });
  return {
    client,
    application,
    presentation: createPresentation(application),
  };
}
