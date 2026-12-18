import { detectBrowser } from "../shared/environment.js";
import { getAutomationOrigins } from "../shared/core.js";
import { loginSites, siteScope } from "./site-scope.js";

// 仅将动态脚本注册到平台配置指定的源和路径。登录页使用单独的匹配列表。

const MAIN_WORLD_SCRIPT = "content/main-world.js";
const PAGE_AGENT_LOADER = "content/load-page-agent.js";
const LOGIN_PAGE_LOADER = "content/load-login-page.js";
const HOST_KEY = detectBrowser() === "Firefox" ? "hostname" : "host";

// Firefox 匹配模式不包括端口号，Chromium 使用包含端口号的 host。
function toMatchPattern(address) {
  try {
    const url = new URL(address);
    return url.protocol !== "http:" && url.protocol !== "https:"
      ? null
      : `${url.protocol}//${url[HOST_KEY]}${url.pathname || "/"}*`;
  } catch {
    return null;
  }
}

async function registerPlatformScripts(apps) {
  const matches = [
    ...new Set(
      siteScope(apps)
        .platforms.flatMap((app) =>
          getAutomationOrigins(app).flatMap((origin) =>
            (app.automation?.pathPrefixes ?? ["/"]).map((prefix) =>
              toMatchPattern(origin + prefix),
            ),
          ),
        )
        .filter((pattern) => !!pattern),
    ),
  ];
  try {
    const registered = await chrome.scripting.getRegisteredContentScripts();
    if (registered.length > 0) {
      await chrome.scripting.unregisterContentScripts({
        ids: registered.map((script) => script.id),
      });
    }
  } catch (error) {
    console.error("[Background] Failed to unregister old scripts:", error);
  }
  if (matches.length === 0) return;
  const loginMatches = [
    ...new Set(
      loginSites
        .map(({ origin, path }) => toMatchPattern(origin + (path ?? "/")))
        .filter((pattern) => !!pattern),
    ),
  ];
  await chrome.scripting.registerContentScripts([
    {
      id: "priority-script",
      matches,
      js: [MAIN_WORLD_SCRIPT],
      allFrames: true,
      runAt: "document_start",
      world: "MAIN",
    },
    {
      id: "main-content-script",
      matches,
      js: [PAGE_AGENT_LOADER],
      allFrames: true,
      runAt: "document_idle",
    },
    {
      id: "login-page-script",
      matches: loginMatches,
      js: [LOGIN_PAGE_LOADER],
      allFrames: true,
      runAt: "document_idle",
    },
  ]);
}

export { registerPlatformScripts };
