// 同一平台开多个标签时分别保留比例。按平台及出现序号保存，不依赖每次加载随机生成的实例 ID。
export const MIN_ZOOM = 50;
export const MAX_ZOOM = 150;
export const ZOOM_STEP = 5;
export const normalizeZoom = (value) =>
  Number.isFinite(value)
    ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(value / ZOOM_STEP) * ZOOM_STEP))
    : 100;

export function zoomTargets(groups, preference) {
  const seen = new Map();
  return groups.flatMap((group, column) =>
    group.chats.map((chat, tab) => {
      const nth = seen.get(chat.appId) ?? 0;
      seen.set(chat.appId, nth + 1);
      const key = JSON.stringify([chat.appId, nth]);
      const value = normalizeZoom(preference?.overrides?.[key] ?? preference?.base);
      return {
        key,
        instanceId: chat.instanceId,
        appId: chat.appId,
        column: column + 1,
        tab: tab + 1,
        value,
      };
    }),
  );
}
export function nextZoom(preference, key, value) {
  if (key === "all") return { base: normalizeZoom(value), overrides: {} };
  const base = normalizeZoom(preference?.base);
  const overrides = { ...preference?.overrides };
  if (normalizeZoom(value) === base) delete overrides[key];
  else overrides[key] = normalizeZoom(value);
  return { base, overrides };
}
