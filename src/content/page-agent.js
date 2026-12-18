// 隔离世界入口。仅接受来自当前扩展父页面的请求，并在页面离开时清理监听器。

import { detectBrowser } from "../shared/environment.js";
import "../shared/protocol.js";
import {
  requestParent,
  notifyParent,
  registerFrameHandlers as listenForRequests,
  connectToParent as waitForParent,
} from "../shared/frame-bridge.js";
import "../shared/platform-state.js";
import "../shared/core.js";
import { handleSiteLoginProbe as shouldSkipPage } from "../shared/login.js";
import "../shared/reply-validation.js";
import "../shared/reply-events.js";
import { createPageAgent } from "./lifecycle.js";
import { PARENT_TIMEOUT_MS, installShortcuts } from "./shortcuts.js";

const EXTENSION_ORIGIN = chrome.runtime.getURL("").replace(/\/$/, "");

if (!shouldSkipPage(EXTENSION_ORIGIN)) {
  waitForParent(PARENT_TIMEOUT_MS, EXTENSION_ORIGIN).then(startPageAgent);
}

function startPageAgent(connected) {
  if (!connected) {
    return;
  }
  const agent = createPageAgent({
    platformFeatures: {
      isFirefox: detectBrowser() === "Firefox",
    },
    transport: {
      request: requestParent,
      notify: notifyParent,
      listen: (handlers) =>
        listenForRequests(
          handlers,
          (source, event) => source === window.parent && event.origin === EXTENSION_ORIGIN,
        ),
    },
  });
  let disposed = false;
  let removeShortcuts;
  installShortcuts()
    .then((remove) => {
      if (disposed) {
        remove();
      } else {
        removeShortcuts = remove;
      }
    })
    .catch((error) => console.error("[AI评审团] Shortcut initialization failed:", error));
  agent.ready.catch((error) => {
    if (!disposed) {
      console.error("[AI评审团] Failed to initialize page agent:", error);
    }
  });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) {
      disposed = true;
      removeShortcuts?.();
      agent.dispose();
    }
  });
}
