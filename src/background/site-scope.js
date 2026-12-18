import { LOGIN_ORIGINS } from "../shared/login.js";
import { getAutomationOrigins } from "../shared/core.js";
import { isSupportedPlatform } from "../shared/five.js";

// 五站原有的第三方登录页面只能运行登录提示脚本，不注入聊天自动化。
export const loginSites = LOGIN_ORIGINS;

export function siteScope(apps) {
  const platforms = apps.filter(({ id }) => isSupportedPlatform(id));
  const origins = platforms.flatMap((app) => getAutomationOrigins(app));
  const frameHosts = [...new Set(origins.map((origin) => new URL(origin).hostname))];
  const requestDomains = [
    ...new Set([...frameHosts, ...loginSites.map((site) => new URL(site.origin).hostname)]),
  ];
  return { platforms, frameHosts, requestDomains };
}
