import { presentation } from "../runtime/hub.js";
import * as React from "react";
const interactionLocks = new Set();
const interactionListeners = new Set();
const updateBlockedState = () => {
  presentation.setPageInteractionBlocked(interactionLocks.size > 0);
  interactionListeners.forEach((e) => e());
};
export function blockInteraction() {
  const lock = Symbol();
  interactionLocks.add(lock);
  updateBlockedState();
  return () => {
    interactionLocks.delete(lock) && updateBlockedState();
  };
}
export const isBlocked = () => interactionLocks.size > 0;
export function useInteractionBlocked() {
  return React.useSyncExternalStore(
    (e) => (interactionListeners.add(e), () => void interactionListeners.delete(e)),
    isBlocked,
  );
}
export function useOverlay() {
  const releaseRef = React.useRef(undefined);
  React.useEffect(() => () => releaseRef.current?.(), []);
  return React.useCallback((t) => {
    t
      ? (releaseRef.current ??= blockInteraction())
      : (releaseRef.current?.(), (releaseRef.current = undefined));
  }, []);
}
