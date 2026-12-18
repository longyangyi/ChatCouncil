import { BUILTIN_CONFIG } from "./config/builtin.js";

export const PLATFORM_IDS = Object.freeze(["ChatGPT", "Gemini", "HunYuan", "ChatGLM", "DeepSeek"]);
export const isSupportedPlatform = (id) => PLATFORM_IDS.includes(id);

// 固定输出顺序。旧版自定义平台可能与内置站点同名，不允许它覆盖五站的地址或脚本范围。
export function filterToFive(config) {
  const groups = config.chatGroups ?? [];
  const custom = new Set(groups.find((group) => group.id === "custom")?.chatAppIds);
  const chatApps = PLATFORM_IDS.flatMap((id) => {
    const app = config.chatApps.find((item) => item.id === id);
    if (!app) return [];
    if (custom.has(id)) return BUILTIN_CONFIG.chatApps.filter((item) => item.id === id);
    return [app];
  });
  const available = new Set(chatApps.map((app) => app.id));
  const chatGroups = groups
    .filter((group) => group.id !== "custom")
    .map((group) => ({
      ...group,
      chatAppIds: PLATFORM_IDS.filter((id) => available.has(id) && group.chatAppIds.includes(id)),
    }))
    .filter((group) => group.chatAppIds.length);
  return { ...config, chatApps, chatGroups };
}
