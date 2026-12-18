import { hubEvents } from "../runtime/events.js";
import { requestComposerFocus } from "../composer/navigation.js";
import { tracker } from "../../shared/hub.js";
import { getActiveInstanceId, recordChatIntent } from "../runtime/chat-intent.js";
import { chatRegistry, client, shortcutStore } from "../runtime/hub.js";
import { useLatest } from "../hooks/useLatest.js";
import { useAction } from "../hooks/useAction.js";
import * as React from "react";
import { isShortcutAction, matchShortcut } from "../../shared/core.js";
function runShortcut(layout, action, index, instanceId) {
  const state = layout.getState();
  switch (action) {
    case "focusInput":
    case "newChat":

    case "summarize":
      return hubEvents.emit(action);
    case "switchLayout":
      if (index) {
        const t = requestComposerFocus();
        return layout.switchPresetAt(index - 1).then(() => {
          layout.getState().activePresetId !== state.activePresetId &&
            (t(),
            tracker.product("workspace_action", {
              action: "switch",
              result: "success",
            }),
            tracker.product("space_switch", {
              outcome: layout.getLastSwitchOutcome(),
            }));
        });
      }
      return;
  }
  const targetId = instanceId ?? getActiveInstanceId(state);
  if (!targetId) return;
  if (action === "closeChat") return layout.removeChat(targetId);
  if (action === "reloadChat") return chatRegistry.get(targetId)?.reload();
}
const shortcutLocks = new Set();
export function lockShortcuts() {
  const lock = Symbol();
  shortcutLocks.add(lock);
  return () => void shortcutLocks.delete(lock);
}
const shortcutsBlocked = () => shortcutLocks.size > 0;
export function useShortcutHandler(layout) {
  const latest = useLatest(useAction());
  React.useEffect(
    () =>
      client.onShortcut((n) => {
        if (
          shortcutsBlocked() ||
          !n ||
          !isShortcutAction(n.action) ||
          !chatRegistry.get(n.instanceId) ||
          !layout.findGroupOf(n.instanceId)
        )
          return;
        recordChatIntent(n.instanceId);
        const r = Number(n.matchObj?.[1]) || undefined;
        latest.current(() => runShortcut(layout, n.action, r, n.instanceId));
      }),
    [layout],
  );
  React.useEffect(() => {
    const n = (n) => {
      if (shortcutsBlocked()) return;
      const r = matchShortcut(n, shortcutStore.get());
      if (!r) return;
      n.preventDefault();
      const i = r.matchObj ? Number(r.matchObj[1]) : undefined;
      latest.current(() => runShortcut(layout, r.action, i));
    };
    window.addEventListener("keydown", n, true);
    return () => window.removeEventListener("keydown", n, true);
  }, [layout]);
}
