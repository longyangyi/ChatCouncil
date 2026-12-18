import * as React from "react";
import { useOverlay } from "../hooks/useInteraction.js";
import { useAction } from "../hooks/useAction.js";
import {
  LayoutContext,
  chatRegistry,
  chatStatus,
  client,
  conversationStore,
  hubLayout,
  optionsStore,
  shortcutStore,
  startExternalDispatch,
} from "../runtime/hub.js";
import { CONVERSATION_PREFIX, LAUNCH_ERRORS, parseLaunchError, tracker } from "../../shared/hub.js";
import { requestComposerFocus } from "../composer/navigation.js";
import { useTranslation } from "react-i18next";
import { ConfigProvider, Modal, message, theme } from "antd";
import { consumeLaunch } from "../runtime/launch.js";
import { PlatformProvider, usePlatforms } from "../platforms/PlatformProvider.jsx";
import { resolveLocale, useOptions } from "../hooks/useOptions.js";
import { useShortcutHandler } from "../shortcuts/actions.js";
import { beginTask, isLayoutBusy, waitForLayoutIdle } from "../hooks/useTasks.js";
import { hubEvents, useHubEvent } from "../runtime/events.js";
import { PlatformErrorType } from "../../shared/platform-state.js";
import { DarkModeContext } from "../platforms/PlatformLogo.jsx";

import { getComponentLocale } from "../i18n/component-locale.js";
import { Desk } from "../studio/Desk.jsx";

import { conversationName } from "./conversationNames.js";

import { retainRounds, startRound } from "../council/round.js";

function useConversationSync(layout, enabled) {
  const state = React.useSyncExternalStore(layout.subscribe, layout.getState);
  const records = React.useSyncExternalStore(
    conversationStore.subscribe,
    conversationStore.getState,
  );
  const runAction = useAction();
  React.useEffect(() => {
    if (enabled) {
      conversationStore.load().catch(() => conversationStore.setError("load"));
    }
  }, [enabled]);
  React.useEffect(() => {
    const current = layout.getState().conversation;
    if (!current) return;
    const saved = records.find((record) => record.id === current.id);
    saved
      ? layout.syncConversationMetadata(saved)
      : runAction(() => layout.removeConversation(current.id));
  }, [records, layout, state.conversation?.id, runAction]);
  React.useEffect(
    () =>
      layout.setConversationErrorHandler(() => {
        conversationStore.setError(layout.getState().conversation?.id);
      }),
    [layout],
  );
  // 切换会话后停止旧轮询，不把之前的页面信息写入新会话。
  React.useEffect(() => {
    if (!enabled || !state.conversation) return;
    const conversationId = state.conversation.id;
    const instanceIds = state.groups.flatMap((group) => group.chats.map((chat) => chat.instanceId));
    let disposed = false;
    let timer;
    const syncPages = async () => {
      await Promise.all(
        instanceIds.map(async (instanceId) => {
          const info = await chatRegistry
            .get(instanceId)
            ?.getPageInfo?.()
            .catch(() => null);
          if (!disposed && info && info.ready !== false && info.persist !== false) {
            await layout
              .updateConversationPage(conversationId, instanceId, info)
              .catch(() => conversationStore.setError(conversationId));
          }
        }),
      );
      if (!disposed) {
        timer = setTimeout(syncPages, 1000);
      }
    };
    syncPages();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [enabled, state.conversation?.id, state.groups, layout]);
  return records;
}

function launchErrorMessage(error, translate) {
  const code = parseLaunchError(error) ?? "invalidRequest";
  return code === "columnLimit"
    ? translate("layout.externalColumnLimit", {
        count: 5,
      })
    : translate(`externalLaunch.${code}`);
}

function ReloadDialog() {
  const setOverlay = useOverlay();
  const { t: translate } = useTranslation();
  const { token } = theme.useToken();
  const [open, setOpen] = React.useState(false);
  React.useLayoutEffect(() => hubLayout.setOnReloadRequired(() => setOpen(true)), []);
  React.useLayoutEffect(() => {
    setOverlay(open);
    return () => setOverlay(false);
  }, [open, setOverlay]);
  return (
    <Modal
      title={translate("layout.refreshTitle")}
      open={open}
      zIndex={token.zIndexPopupBase + 1000}
      okText={translate("layout.refreshNow")}
      cancelText={translate("layout.refreshLater")}
      transitionName={""}
      onCancel={() => setOpen(false)}
      onOk={() => window.location.reload()}
    >
      {translate("layout.refreshConfirm")}
    </Modal>
  );
}
const launchRequest = consumeLaunch();
const externalPresetId = window.history.state?.schExternalPresetId;

const WIDTH_BREAKPOINTS = [
  [1840, 5],
  [1440, 4],
  [1010, 3],
  [650, 2],
];

function Workspace() {
  const { t: translate, i18n } = useTranslation();

  const runAction = useAction();
  const { configs } = usePlatforms();
  const configRef = React.useRef(configs);
  configRef.current = configs;
  const { options, locale, isDarkMode, colMaxCount, primaryColor } = useOptions();
  const state = React.useSyncExternalStore(hubLayout.subscribe, hubLayout.getState);
  const [initialized, setInitialized] = React.useState(false);
  const [externalLayoutReady, setExternalLayoutReady] = React.useState(false);
  const [launchPending, setLaunchPending] = React.useState(!!launchRequest.request?.autoSend);
  const [clearLaunchDraft, setClearLaunchDraft] = React.useState(false);

  const mainRef = React.useRef(null);
  const [mainWidth, setMainWidth] = React.useState(0);
  const conversations = useConversationSync(hubLayout, initialized);
  React.useEffect(() => {
    if (initialized) retainRounds(state.presets.map((preset) => preset.id));
  }, [initialized, state.presets]);
  React.useLayoutEffect(() => {
    if (!initialized) return;
    const main = mainRef.current.querySelector(".pane-grid");
    const measure = () => setMainWidth(main.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [initialized]);
  React.useLayoutEffect(
    () =>
      hubLayout.setBeforeSwitch(({ remote, phase }) =>
        isLayoutBusy()
          ? remote || phase === "commit"
            ? waitForLayoutIdle().then(() => true)
            : (message.info(translate("workspace.busy")), false)
          : true,
      ),
    [translate],
  );
  useShortcutHandler(hubLayout);
  useHubEvent("newChat", () => {
    if (!initialized || launchPending || isLayoutBusy()) return;
    runAction(async () => {
      const focus = requestComposerFocus();
      await hubLayout.createConversation();
      focus();
    });
  });
  // 外部启动时以后台确认过的平台列表为准。若配置已变动，回到普通工作区并取消自动发送。
  const initializeWorkspace = async () => {
    await shortcutStore.load();
    const savedOptions = await optionsStore.load();
    await hubLayout.loadConversationLinks(client.storage, savedOptions.layoutPresets);
    const language = resolveLocale(savedOptions.language);
    if (launchRequest.request)
      try {
        const resolved = await client.commands.request("resolveExternalLayout", {
          platforms: launchRequest.request.platforms,
        });
        const preset = resolved.options.layoutPresets.find(
          (candidate) => candidate.id === resolved.presetId,
        );
        const currentConfigs = configRef.current;
        const availableIds = new Set(currentConfigs.map((platform) => platform.id));
        if (!preset || preset.chatAppIdGroups.flat().some((appId) => !availableIds.has(appId)))
          throw Error(LAUNCH_ERRORS.configChanged);
        hubLayout.initialize(
          {
            ...resolved.options,
            language,
          },
          currentConfigs,
          {
            localActiveSelection: true,
            activePresetId: resolved.presetId,
          },
        );
        if (
          JSON.stringify(
            hubLayout.getState().groups.map((group) => group.chats.map((chat) => chat.appId)),
          ) !== JSON.stringify(preset.chatAppIdGroups)
        )
          throw Error(LAUNCH_ERRORS.layoutUnavailable);
        window.history.replaceState(
          {
            ...window.history.state,
            schExternalPresetId: resolved.presetId,
          },
          "",
        );
        setExternalLayoutReady(true);
      } catch (error) {
        message.error(launchErrorMessage(error, i18n.getFixedT(language)));
        setLaunchPending(false);
        hubLayout.initialize(
          {
            ...savedOptions,
            language,
          },
          configs,
        );
        await hubLayout.save();
      }
    else {
      hubLayout.initialize(
        {
          ...savedOptions,
          language,
        },
        configs,
        typeof externalPresetId == "string"
          ? {
              localActiveSelection: true,
              activePresetId: externalPresetId,
            }
          : undefined,
      );
      await hubLayout.save();
      if (launchRequest.error) {
        message.error(launchErrorMessage(launchRequest.error, i18n.getFixedT(language)));
      }
    }
    setInitialized(true);
    if (language !== savedOptions.language) {
      await optionsStore.patch({
        language,
      });
    }
  };
  React.useEffect(() => {
    initializeWorkspace().catch((error) => {
      tracker.error(error, "page");
      message.error(translate("appError.unknown"));
    });
  }, []);
  // 仅在外部布局就绪后派发一次。任一平台失败时保留输入，供用户重试。
  React.useEffect(() => {
    const request = launchRequest.request;
    if (!externalLayoutReady || !request?.autoSend) return;
    const { activePresetId, groups } = hubLayout.getState();
    const chats = groups.flatMap((group) => group.chats);
    const round = startRound(activePresetId, request.query, chats, {
      registry: chatRegistry,
      status: chatStatus,
    });
    const finishTask = beginTask("externalDispatch");
    hubEvents.emit("roundStarted");
    const stopDispatch = startExternalDispatch(
      request.query,
      chats,
      {
        onResult: round.onResult,
        onComplete: (results) => {
          round.finish();
          finishTask();
          setLaunchPending(false);
          const failures = results.filter(({ result }) => !result.ok);
          setClearLaunchDraft(failures.length === 0);
          for (let failure of failures)
            if (failure.result.error?.type === PlatformErrorType.Timeout) {
              tracker.error(Error(failure.result.error.message), "page", {
                chatAppId: failure.chatAppId,
                instanceId: failure.instanceId,
                action: "externalSend",
              });
            }
        },
      },
      {
        isMounted: (instanceId) =>
          hubLayout
            .getState()
            .groups.some((group) => group.chats.some((chat) => chat.instanceId === instanceId)),
        subscribeLayout: (listener) => hubLayout.subscribe(listener),
      },
    );
    return () => {
      stopDispatch();
      round.finish();
      finishTask();
    };
  }, [externalLayoutReady]);
  React.useEffect(() => {
    if (initialized) {
      runAction(() => hubLayout.updateConfigs(configs, locale ?? "en"));
    }
  }, [configs, initialized]);
  const keepSpacesAlive = options?.keepSpacesAlive !== false;
  React.useEffect(() => {
    if (initialized) {
      hubLayout.setKeepAlive(keepSpacesAlive);
    }
  }, [initialized, keepSpacesAlive]);
  React.useEffect(() => {
    if (initialized && options) {
      hubLayout.syncSavedPresets(options);
    }
  }, [initialized, options?.layoutRevision]);
  React.useEffect(() => {
    if (initialized && (externalLayoutReady || typeof externalPresetId == "string")) {
      window.history.replaceState(
        {
          ...window.history.state,
          schExternalPresetId: state.activePresetId,
        },
        "",
      );
    }
  }, [initialized, externalLayoutReady, state.activePresetId]);
  React.useEffect(() => {
    if (locale) {
      i18n.changeLanguage(locale);
    }
  }, [locale]);
  const activePreset = state.presets.find((preset) => preset.id === state.activePresetId);
  React.useEffect(() => {
    if (activePreset) {
      document.title = `${conversationName(activePreset, locale)} - ${translate("header.extensionName")}`;
    }
  }, [activePreset, translate, locale]);
  if (!initialized || !options || !primaryColor) return null;
  const automatic = WIDTH_BREAKPOINTS.find(([width]) => mainWidth >= width)?.[1] ?? 1;
  const columns =
    Number.isInteger(colMaxCount) && colMaxCount >= 1 && colMaxCount <= 5 ? colMaxCount : automatic;
  return (
    <LayoutContext.Provider value={hubLayout}>
      <DarkModeContext.Provider value={isDarkMode}>
        <ConfigProvider locale={getComponentLocale(locale)}>
          <ReloadDialog />
          <div className="ai-council" ref={mainRef}>
            <Desk
              state={state}
              options={options}
              columns={columns}
              initialQuery={launchRequest.request?.query ?? ""}
              launchPending={launchPending}
              clearLaunchDraft={clearLaunchDraft}
              presetIds={[
                ...state.presets.map((preset) => preset.id),
                ...conversations.map((record) => CONVERSATION_PREFIX + record.id),
              ]}
            />
          </div>
        </ConfigProvider>
      </DarkModeContext.Provider>
    </LayoutContext.Provider>
  );
}
export const App = () => (
  <PlatformProvider>
    <Workspace />
  </PlatformProvider>
);
