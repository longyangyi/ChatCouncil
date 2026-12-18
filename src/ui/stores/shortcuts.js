import {
  DEFAULT_SHORTCUTS,
  DEFAULT_SHORTCUT_CONFIG,
  STORAGE_KEYS,
  resolveShortcuts,
} from "../../shared/core.js";

export function createShortcutStore({ storage }) {
  let config = DEFAULT_SHORTCUT_CONFIG;
  let shortcuts = DEFAULT_SHORTCUTS;
  let unsubscribe;
  const listeners = new Set();
  function applyConfig(incoming) {
    config = incoming ?? DEFAULT_SHORTCUT_CONFIG;
    shortcuts = resolveShortcuts(config);
    listeners.forEach((listener) => listener());
  }
  return {
    get: () => shortcuts,
    getConfig: () => config,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async load() {
      unsubscribe ??= storage.watch(STORAGE_KEYS.shortcutConfig, applyConfig);
      applyConfig(await storage.get(STORAGE_KEYS.shortcutConfig));
    },
    save: (config) => storage.set(STORAGE_KEYS.shortcutConfig, config),
    dispose() {
      unsubscribe?.();
      unsubscribe = undefined;
      listeners.clear();
    },
  };
}
