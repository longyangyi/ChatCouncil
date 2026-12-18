// 保存和恢复对话链接。过滤敏感查询参数，移除跟踪参数，限制标题长度。
import { isAutomationUrl, isAutomationOrigin } from "./core.js";
export const CONVERSATION_PREFIX = `conversation:`;

export function resolveConversationUrl(platform, ...urls) {
  return urls.map((url) => sanitizeConversationUrl(url, platform)).find(Boolean) ?? platform.url;
}
export const truncateConversationTitle = (title) => Array.from(title.trim()).slice(0, 80).join(``);
const PLATFORM_TITLE_ALIASES = {
  ChatGPT: [`Chat GPT`, `OpenAI ChatGPT`],
  Gemini: [`Google Gemini`],
  Claude: [`Claude AI`],
  DeepSeek: [`DeepSeek Chat`],
};

export function stripPlatformTitleSuffix(title, id, name = id) {
  const trimmed = title.trim();
  const aliases = [...new Set([id, name, ...(PLATFORM_TITLE_ALIASES[id] ?? [])])].sort(
    (left, right) => right.length - left.length,
  );
  for (let alias of aliases) {
    if (!alias || !trimmed.toLowerCase().endsWith(alias.toLowerCase())) continue;
    const prefix = trimmed.slice(0, -alias.length);
    if (/\s*[-–—|·•]\s*$/.test(prefix)) return prefix.replace(/\s*[-–—|·•]\s*$/, ``).trim();
  }
  return trimmed;
}

export function sanitizeConversationUrl(href, platform) {
  if (!(typeof href != `string` || href.length > 8192))
    try {
      const url = new URL(href);
      if (
        ![`http:`, `https:`].includes(url.protocol) ||
        url.username ||
        url.password ||
        (platform && !isAutomationUrl(platform, url.href))
      )
        return;
      for (let key of url.searchParams.keys())
        if (/^(access_token|id_token|token|code|password|api[_-]?key|authorization)$/i.test(key))
          return;
      for (let key of [...url.searchParams.keys()]) {
        if (/^(utm_|fbclid$|gclid$)/i.test(key)) {
          url.searchParams.delete(key);
        }
      }
      return url.href;
    } catch {
      return;
    }
}

export function resolveNavigationUrl(target, platform, fallback) {
  if (typeof target == `string`)
    try {
      const url = new URL(target);
      if ([`http:`, `https:`].includes(url.protocol) && !url.username && !url.password)
        return target;
    } catch {}
  return sanitizeConversationUrl(fallback, platform) ?? platform.url;
}

export function isPlatformHome(href, platform) {
  try {
    const url = new URL(href);
    const home = new URL(platform.url);
    return (
      isAutomationOrigin(platform, url.origin) &&
      url.pathname.replace(/\/$/, ``) === home.pathname.replace(/\/$/, ``) &&
      url.hash === home.hash
    );
  } catch {
    return false;
  }
}
