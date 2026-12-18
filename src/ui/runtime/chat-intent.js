import { hubEvents } from "./events.js";

let lastActiveInstanceId;
export function recordChatIntent(instanceId) {
  lastActiveInstanceId = instanceId;
  hubEvents.emit("chatIntentObserved");
}
export function getActiveInstanceId(layout) {
  const visibleGroups = layout.groups.filter(
    (group) => !layout.fullscreenGroupId || group.groupId === layout.fullscreenGroupId,
  );
  if (
    lastActiveInstanceId &&
    visibleGroups.some((group) =>
      group.chats.some((chat) => chat.instanceId === lastActiveInstanceId),
    )
  )
    return lastActiveInstanceId;
  const firstGroup = visibleGroups[0];
  return firstGroup && (layout.activeChats[firstGroup.groupId] ?? firstGroup.chats[0]?.instanceId);
}
