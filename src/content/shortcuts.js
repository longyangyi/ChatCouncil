// 监听快捷键配置变化，将匹配的可信键盘事件转发到后台。

import { HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import { requestParent } from "../shared/frame-bridge.js";
import {
  resolveShortcuts as normalizeShortcuts,
  STORAGE_KEYS as StorageKeys,
  matchShortcut,
  DEFAULT_SHORTCUTS,
  CONTENT_SHORTCUT_ACTION as SHORTCUT_ACTION,
  localStore as settingsStorage,
} from "../shared/core.js";

const getSetting = settingsStorage.get;
const watchSetting = settingsStorage.watch;
const PARENT_TIMEOUT_MS = 30000;

async function installShortcuts() {
  const instanceId = await requestParent("getInstanceId", undefined, PARENT_TIMEOUT_MS);
  let shortcuts = DEFAULT_SHORTCUTS;
  const update = (value) => {
    shortcuts = normalizeShortcuts(value);
  };
  getSetting(StorageKeys.shortcutConfig).then(update);
  const unsubscribe = watchSetting(StorageKeys.shortcutConfig, update);
  const onKeyDown = (event) => {
    if (!event.isTrusted) {
      return;
    }
    const match = matchShortcut(event, shortcuts);
    if (match) {
      event.preventDefault();
      event.stopPropagation();
      chrome.runtime
        .sendMessage({
          source: HUB_SOURCE,
          action: SHORTCUT_ACTION,
          data: {
            instanceId,
            action: match.action,
            matchObj: match.matchObj ?? undefined,
          },
        })
        .catch(() => {});
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => {
    unsubscribe();
    window.removeEventListener("keydown", onKeyDown, true);
  };
}

export { PARENT_TIMEOUT_MS, installShortcuts };
