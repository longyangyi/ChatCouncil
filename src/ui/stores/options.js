import { DEFAULT_OPTIONS, normalizeLayoutRevision } from "../../shared/hub.js";
import { STORAGE_KEYS } from "../../shared/core.js";

// 本地折叠操作先更新界面。异步写入完成时按序号合并，防止较晚返回的旧请求覆盖用户的新选择。
export function createOptionsStore({ storage, commands }) {
  let options;
  const listeners = new Set();
  let unwatch;
  let localOverrides;
  let confirmedOverrides;
  const confirmedWrites = {
    sidebarCollapsed: 0,
  };
  const pendingWrites = new Map();
  let writeCounter = 0;
  let changeCounter = 0;
  function publish(incoming) {
    options = {
      ...incoming,
      sidebarCollapsed: incoming.sidebarCollapsed === true,
      ...localOverrides,
      layoutRevision: normalizeLayoutRevision(incoming.layoutRevision),
    };
    listeners.forEach((listener) => listener());
  }
  function mergePendingWrites() {
    if (confirmedOverrides) {
      localOverrides = {
        ...confirmedOverrides,
      };
      for (let [sequence, patch] of pendingWrites)
        patch.sidebarCollapsed !== undefined &&
          sequence > confirmedWrites.sidebarCollapsed &&
          (localOverrides.sidebarCollapsed = patch.sidebarCollapsed);
      options && publish(options);
    }
  }
  return {
    get: () => options,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async load() {
      unwatch ??= storage.watch(STORAGE_KEYS.options, (updated) => {
        changeCounter++;
        publish({
          ...DEFAULT_OPTIONS,
          ...updated,
        });
      });
      const initialCounter = changeCounter;
      const stored = await commands.request("updateOptions", {});
      const latest =
        options && changeCounter !== initialCounter
          ? options
          : {
              ...DEFAULT_OPTIONS,
              ...stored,
            };
      localOverrides ??= {
        sidebarCollapsed: latest.sidebarCollapsed === true,
      };
      confirmedOverrides ??= {
        ...localOverrides,
      };
      publish(latest);
      return options;
    },
    patch: async (patch) => {
      const localPatch = {};
      localOverrides &&
        Object.hasOwn(patch, "sidebarCollapsed") &&
        (localPatch.sidebarCollapsed = patch.sidebarCollapsed === true);
      const sequence = Object.keys(localPatch).length ? ++writeCounter : undefined;
      sequence !== undefined && (pendingWrites.set(sequence, localPatch), mergePendingWrites());
      try {
        await commands.request("updateOptions", patch);
        sequence !== undefined &&
          confirmedOverrides &&
          (localPatch.sidebarCollapsed !== undefined &&
            sequence > confirmedWrites.sidebarCollapsed &&
            ((confirmedOverrides.sidebarCollapsed = localPatch.sidebarCollapsed),
            (confirmedWrites.sidebarCollapsed = sequence)),
          pendingWrites.delete(sequence),
          mergePendingWrites());
      } catch (error) {
        throw (
          sequence !== undefined && (pendingWrites.delete(sequence), mergePendingWrites()),
          error
        );
      }
    },
    saveLayout: (patch, expectedRevision) =>
      commands.request("saveLayout", {
        patch,
        expectedRevision,
      }),
    dispose() {
      unwatch?.();
      unwatch = undefined;
      listeners.clear();
    },
  };
}
