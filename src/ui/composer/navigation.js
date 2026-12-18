import { hubEvents } from "../runtime/events.js";
import { broadcast } from "../runtime/hub.js";

let focusSequence = 0;
export function requestComposerFocus() {
  const requestId = ++focusSequence;
  hubEvents.emit("composerNavigationFocus", requestId, false);
  return () => hubEvents.emit("composerNavigationFocus", requestId, true);
}
export const { broadcastMessage } = broadcast;
