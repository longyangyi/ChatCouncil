// 公共接口，具体实现位于各功能模块。
export {
  isAutomationScope,
  getAutomationOrigins,
  isAutomationOrigin,
  isAutomationUrl,
} from "./automation-scope.js";
export {
  PLATFORM_READY_TIMEOUT_MS,
  SEND_TIMEOUT_MS,
  FILE_SEND_TIMEOUT_MS,
  TWO_WEEKS_MS,
  ONE_WEEK_MS,
  STORAGE_KEYS,
  DEVICE_REGISTRY_KEY,
} from "./constants.js";
export {
  isRecord,
  isNonEmptyText,
  isHttpUrl,
  isSelectorConfig,
  isActionConfig,
  isNetworkRule,
} from "./platform-schema.js";
export {
  FIXED_SHORTCUT_ACTIONS,
  INDEXED_SHORTCUT_ACTIONS,
  SHORTCUT_ACTIONS,
  PANEL_SHORTCUT_ACTIONS,
  DEFAULT_SHORTCUT_CONFIG,
  DEFAULT_SHORTCUT_KEYS,
  isShortcutAction,
  isIndexedShortcut,
  isPanelShortcut,
  resolveShortcuts,
  DEFAULT_SHORTCUTS,
  matchShortcut,
  GLOBAL_SHORTCUT_ACTIONS,
  DEFAULT_GLOBAL_SHORTCUTS,
  resolveGlobalShortcut,
  formatShortcutKey,
  formatShortcut,
  CONTENT_SHORTCUT_ACTION,
  SHORTCUT_TRIGGERED_EVENT,
  isShortcutPayload,
  isShortcutEvent,
} from "./shortcuts.js";
export { localStore, sessionStore, syncStore } from "./storage.js";
