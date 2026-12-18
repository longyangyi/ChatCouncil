import { localStore } from "../shared/core.js";
import { registerBackgroundHandlers } from "../shared/background-messages.js";
import { registerLoginHandlers } from "../shared/login.js";
import { configStore } from "./config.js";
import { registerPlatformScripts } from "./scripts.js";
import { buildNetworkRules, replaceNetworkRules } from "./network.js";
import { createOptionHandlers } from "./options.js";
import { createConversationHandlers } from "./conversations.js";
import { registerShortcutRelay } from "./shortcuts.js";

async function refreshRuntime() {
  const { chatApps } = configStore.getBuiltinConfig();
  const extensionHost = new URL(chrome.runtime.getURL("")).hostname;
  const results = await Promise.allSettled([
    replaceNetworkRules(buildNetworkRules(chatApps, extensionHost)),
    registerPlatformScripts(chatApps),
  ]);
  for (const result of results) {
    if (result.status === "rejected")
      console.error("[Background] Platform setup failed:", result.reason);
  }
}

// MV3 后台可能重启，先注册监听器。只允许读取本地配置，不再接受平台配置写入命令。
registerShortcutRelay();
registerLoginHandlers();
const openHub = () => chrome.tabs.create({ url: chrome.runtime.getURL("chatHub.html") });
chrome.action.onClicked.addListener(openHub);
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") openHub();
  if (reason === "update") {
    // 浏览器会跨版本保留旧版卸载页，升级时显式解除绑定。
    chrome.runtime
      .setUninstallURL("")
      ?.catch((error) =>
        console.warn("[Background] Could not clear the previous uninstall URL:", error),
      );
  }
});

registerBackgroundHandlers({
  async initializeConfigs() {
    await initialized;
    return configStore.getCurrentConfig();
  },
  ...createOptionHandlers({
    storage: localStore,
    config: configStore,
    language: () => chrome.i18n.getUILanguage(),
  }),
  ...createConversationHandlers({ storage: localStore, config: configStore }),
  getConfigInfo: configStore.getConfigInfo,
});

const initialized = refreshRuntime().catch((error) => {
  console.error("[Background] Failed to initialize:", error);
});
