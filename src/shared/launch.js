// 外部调用链接的平台校验和空间匹配。按原始 ID 精确匹配后再尝试忽略大小写。
export const LAUNCH_ERRORS = {
  invalidSend: `[SCH_EXTERNAL_INVALID_SEND]`,
  emptyQuery: `[SCH_EXTERNAL_EMPTY_QUERY]`,
  emptyPlatforms: `[SCH_EXTERNAL_EMPTY_PLATFORMS]`,
  invalidPlatform: `[SCH_EXTERNAL_INVALID_PLATFORM]`,
  unknownPlatform: `[SCH_EXTERNAL_UNKNOWN_PLATFORM]`,
  ambiguousPlatform: `[SCH_EXTERNAL_AMBIGUOUS_PLATFORM]`,
  invalidRequest: `[SCH_EXTERNAL_INVALID_REQUEST]`,
  consumeFailed: `[SCH_EXTERNAL_CONSUME_FAILED]`,
  configChanged: `[SCH_EXTERNAL_CONFIG_CHANGED]`,
  layoutUnavailable: `[SCH_EXTERNAL_LAYOUT_UNAVAILABLE]`,
  columnLimit: `[SCH_EXTERNAL_COLUMN_LIMIT]`,
};

export function parseLaunchError(error) {
  const message =
    typeof error == `string`
      ? error
      : error && typeof error == `object` && `message` in error && typeof error.message == `string`
        ? error.message
        : ``;
  return Object.keys(LAUNCH_ERRORS).find((key) => message.includes(LAUNCH_ERRORS[key]));
}
export const COLUMN_LIMIT_ERROR = LAUNCH_ERRORS.columnLimit;

export function resolveLaunchPlatforms(requested, apps) {
  if (!Array.isArray(requested) || !requested.length) throw Error(LAUNCH_ERRORS.emptyPlatforms);
  const ids = new Set(apps.map((app) => app.id));
  const lookup = new Map();
  for (let app of apps) {
    const lower = app.id.toLowerCase();
    lookup.set(lower, [...(lookup.get(lower) ?? []), app.id]);
  }
  const resolved = new Set();
  for (let raw of requested) {
    if (typeof raw != `string` || !raw.trim()) throw Error(LAUNCH_ERRORS.invalidPlatform);
    const id = raw.trim();
    if (ids.has(id)) resolved.add(id);
    else {
      const matches = lookup.get(id.toLowerCase());
      if (!matches) throw Error(LAUNCH_ERRORS.unknownPlatform);
      if (matches.length !== 1) throw Error(LAUNCH_ERRORS.ambiguousPlatform);
      resolved.add(matches[0]);
    }
  }
  return [...resolved];
}

export function findMatchingWorkspace(workspaces, activeId, platforms) {
  const selected = new Set(platforms);
  const matches = (workspace) => {
    const ids = workspace.chatAppIdGroups.flat();
    return (
      workspace.chatAppIdGroups.length <= 8 &&
      ids.length === selected.size &&
      new Set(ids).size === ids.length &&
      ids.every((id) => selected.has(id))
    );
  };
  return (
    workspaces.find((workspace) => workspace.id === activeId && matches(workspace)) ??
    workspaces.find(matches)
  );
}
