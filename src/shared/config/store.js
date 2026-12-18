// 只读取随安装包发布的平台配置。旧版缓存和自定义站点保留在本机，不读取也不覆盖。
import { filterToFive } from "../five.js";
import { validatePlatformConfig } from "./validation.js";
export const CUSTOM_GROUP_ID = "custom";

export function expandPlatformGroups(config) {
  const apps = new Map(config.chatApps.map((app) => [app.id, app]));
  return config.chatGroups
    .map((group) => ({
      id: group.id,
      chatApps: group.chatAppIds.map((id) => apps.get(id)).filter((app) => !!app),
    }))
    .filter((group) => group.chatApps.length > 0);
}

export function createConfigStore({ builtin, configRuntimeVersion }) {
  let checked;
  function getBuiltinConfig() {
    if (!checked) {
      const config = filterToFive(builtin);
      validatePlatformConfig(config, configRuntimeVersion);
      checked = config;
    }
    return checked;
  }

  const getCurrentConfig = async () => getBuiltinConfig();
  return {
    getBuiltinConfig,
    getCurrentConfig,
    async getConfigInfo() {
      const { version } = getBuiltinConfig();
      return {
        currentVersion: version,
        builtinVersion: version,
        isUsingCache: false,
        customAppCount: 0,
      };
    },
  };
}
