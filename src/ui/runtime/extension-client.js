import { detectBrowser } from "../../shared/environment.js";
import { RUNTIME_INFO, onConfigChanged, requestBackground } from "../../shared/hub.js";
import { isShortcutEvent, localStore, sessionStore } from "../../shared/core.js";

export function createExtensionClient() {
  return {
    metadata: RUNTIME_INFO,
    storage: localStore,
    sessionStorage: sessionStore,
    commands: {
      request: requestBackground,
    },
    language: () => chrome.i18n.getUILanguage(),
    platformName: detectBrowser,
    hubUrl: () => chrome.runtime.getURL("chatHub.html"),
    onConfigChanged,
    onShortcut(callback) {
      let tabId;
      chrome.tabs
        ?.getCurrent?.()
        .then((tab) => {
          tabId = tab?.id;
        })
        .catch(() => {});
      const listener = (message, sender) => {
        sender.id === chrome.runtime.id &&
          !sender.tab &&
          isShortcutEvent(message) &&
          message.tabId === tabId &&
          callback(message);
      };
      chrome.runtime.onMessage.addListener(listener);
      return () => chrome.runtime.onMessage.removeListener(listener);
    },
  };
}
