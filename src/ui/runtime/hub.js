import { BUILTIN_CONFIG, tracker } from "../../shared/hub.js";
import * as React from "react";
import { createHub } from "./application.js";
import { createExtensionClient } from "./extension-client.js";
import { serializeFiles } from "../../shared/frame-bridge.js";
const LazyPlatformPage = React.lazy(() =>
  import("../platforms/IframePlatformPage.jsx").then(({ IframePlatformPage }) => ({
    default: IframePlatformPage,
  })),
);
const hub = createHub({
  client: createExtensionClient(),
  builtin: BUILTIN_CONFIG,
  serializeFiles,
  onSendResult: tracker.sendResult,
  onSendBatch: tracker.sendBatch,
  onPanelReadiness: (metrics) => tracker.product("panel_readiness", metrics),
  createPresentation() {
    return {
      PlatformPage: LazyPlatformPage,
      setPageInteractionBlocked: (blocked) =>
        document.body.classList.toggle("iframes-inert", blocked),
    };
  },
});
export const LayoutContext = React.createContext(undefined);
export function useLayout() {
  const layout = React.useContext(LayoutContext);
  if (!layout) throw Error("useLayoutStore must be used within LayoutStoreContext");
  return layout;
}
export function useLayoutState(select) {
  const layout = useLayout();
  return React.useSyncExternalStore(layout.subscribe, () => select(layout.getState()));
}
const { client, application, presentation } = hub;
export const {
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
  configService,
  platformTelemetryId,
} = application;
export const useChatStatus = (instanceId) =>
  React.useSyncExternalStore(chatStatus.subscribe, () => chatStatus.get(instanceId));
export { client, presentation };
