// 超时和持久化键名。更改键名时需兼顾已有用户数据。

export const PLATFORM_READY_TIMEOUT_MS = 10000;
export const SEND_TIMEOUT_MS = 90000;
export const FILE_SEND_TIMEOUT_MS = 150000;
export const TWO_WEEKS_MS = 1209600000;
export const ONE_WEEK_MS = 604800000;
export const STORAGE_KEYS = {
  clientId: `clientId`,
  appInfo: `appInfo`,
  appInfoCheck: `appInfoCheckV1`,
  options: `options`,
  savedConversations: `savedConversations`,
  promptOptimizationUsage: `promptOptimizationUsage`,
  lastWelcomeVersion: `lastWelcomeVersion`,
  lastWorkspaceWelcomeVersion: `lastWorkspaceWelcomeVersion`,
  feedbackRecord: `feedbackRecord`,
  firstUsedAt: `firstUsedAt`,
  surveyRecord: `surveyRecord`,
  surveyInvitations: `surveyInvitations`,
  cachedConfig: `cachedConfigV2`,
  customConfig: `customConfig`,
  shortcutConfig: `shortcutConfig`,
  installWeek: `installWeek`,
  telemetryCountry: `telemetryCountry`,
  attribution: `attribution`,
  toolbarPinHint: `toolbarPinHint`,
  shareInvitation: `shareInvitation`,
  presenceDeviceId: `presenceDeviceId`,
  hubLastUsedDay: `hubLastUsedDay`,
  installStatusAt: `installStatusAt`,
  recentPlatforms: `recentPlatforms`,
};
export const DEVICE_REGISTRY_KEY = `hubDevices`;
