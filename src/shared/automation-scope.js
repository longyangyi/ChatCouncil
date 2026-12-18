// 先检查允许的来源，再按路径前缀和排除路径判断自动填写范围。

function parsePlatformUrl(href) {
  try {
    const url = new URL(href);
    return [`http:`, `https:`].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.hostname.includes(`*`)
      ? url
      : undefined;
  } catch {
    return;
  }
}

export function isAutomationScope(scope) {
  return !scope || typeof scope != `object` || Array.isArray(scope)
    ? false
    : Object.entries(scope).every(([field, entries]) =>
        ![`origins`, `pathPrefixes`, `excludedPathPrefixes`].includes(field) ||
        !Array.isArray(entries)
          ? false
          : entries.every((value) => {
              if (typeof value != `string`) return false;
              if (field !== `origins`)
                return value.startsWith(`/`) && !/[\\?#*]/.test(value) && !value.startsWith(`//`);
              const url = parsePlatformUrl(value);
              return !!url && url.pathname === `/` && !url.search && !url.hash;
            }),
      );
}

export function getAutomationOrigins(platform) {
  const url = parsePlatformUrl(platform.url);
  return !url || (platform.automation !== undefined && !isAutomationScope(platform.automation))
    ? []
    : [
        ...new Set([
          url.origin,
          ...(platform.automation?.origins ?? []).map((value) => new URL(value).origin),
        ]),
      ];
}

export function isAutomationOrigin(platform, origin) {
  return getAutomationOrigins(platform).includes(origin);
}
const matchesPathPrefix = (path, prefix) =>
  path === prefix || path.startsWith(prefix.endsWith(`/`) ? prefix : `${prefix}/`);

export function isAutomationUrl(platform, href) {
  const url = parsePlatformUrl(href);
  if (!url || !isAutomationOrigin(platform, url.origin)) return false;
  const scope = platform.automation;
  return (
    (!scope?.pathPrefixes ||
      scope.pathPrefixes.some((prefix) => matchesPathPrefix(url.pathname, prefix))) &&
    !scope?.excludedPathPrefixes?.some((prefix) => matchesPathPrefix(url.pathname, prefix))
  );
}
