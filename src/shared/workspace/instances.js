// 持久化布局记录平台 ID，运行时另为同站点的不同标签分配实例 ID。
import { createId } from "../environment.js";
let instanceSequence = 0;
const nextSequence = () => ++instanceSequence;

export function createChatInstance(appId) {
  return {
    instanceId: createId(),
    appId,
    seq: nextSequence(),
  };
}

export function createChatGroup(ids, columnId = createId()) {
  return {
    groupId: createId(),
    columnId,
    seq: nextSequence(),
    chats: ids.map(createChatInstance),
  };
}
export const createChatGroups = (groups, columns) =>
  groups.map((ids, index) => createChatGroup(ids, columns?.[index]?.id));

export function syncColumnIds(groups, columns) {
  return groups.every((group, index) => group.columnId === columns[index]?.id)
    ? groups
    : groups.map((group, index) => ({
        ...group,
        columnId: columns[index].id,
      }));
}
export const getPlatformIdGroups = (groups) =>
  groups.map((group) => group.chats.map((chat) => chat.appId));
export const sortBySequence = (instances) =>
  instances.slice().sort((left, right) => left.seq - right.seq);
