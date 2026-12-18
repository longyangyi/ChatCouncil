// 公共接口，具体实现位于各功能模块。
export { getFrameState, stripDeliveryDetails } from "./delivery.js";
export {
  CONVERSATION_PREFIX,
  resolveConversationUrl,
  truncateConversationTitle,
  stripPlatformTitleSuffix,
  sanitizeConversationUrl,
  resolveNavigationUrl,
  isPlatformHome,
} from "./conversations.js";
export { SELF_REPORTED_SOURCES, canReportAttribution } from "./analytics/attribution.js";
export { getLocalizedReleaseNotes } from "./release-notes.js";
export { EXTERNAL_SEND_METRICS, normalizeBatchResult } from "./analytics/events.js";
export {
  analytics,
  getPanelWidthBucket,
  normalizePageLanguage,
  normalizeSendResult,
  tracker,
} from "./analytics/tracker.js";
export { isAppInfo } from "./config/validation.js";
export { CUSTOM_GROUP_ID, expandPlatformGroups, createConfigStore } from "./config/store.js";
export {
  ThemeMode,
  Language,
  normalizeLanguage,
  resolveLanguage,
  getExplicitLanguage,
  LANGUAGE_NAMES,
} from "./locale.js";
export {
  WORKSPACE_ICONS,
  normalizeWorkspaceIdentity,
  isWorkspaceNameTaken,
  uniqueWorkspaceName,
} from "./workspace/identity.js";
export { DEFAULT_OPTIONS, defaultWorkspaceName } from "./workspace/defaults.js";
export {
  LAUNCH_ERRORS,
  parseLaunchError,
  COLUMN_LIMIT_ERROR,
  resolveLaunchPlatforms,
  findMatchingWorkspace,
} from "./launch.js";
export { normalizeLayoutRevision, createSerialQueue } from "./workspace/queue.js";
export { calculateColumnWidths, resizeColumns } from "./workspace/widths.js";
export {
  SUMMARY_ID,
  normalizeSummaryParticipants,
  normalizeSummary,
  isDefaultSummary,
  calculateSummaryLayout,
  canResizeSummary,
  resizeSummaryWeight,
  limitSummaryParticipants,
  resolveSummaryParticipants,
  serializeSummaryParticipants,
} from "./workspace/summary.js";
export {
  normalizeColumnWeight,
  normalizeColumns,
  normalizeWorkspaceLayout,
  getDefaultPlatformGroups,
  resolveWorkspaces,
} from "./workspace/layout.js";
export {
  createChatInstance,
  createChatGroup,
  createChatGroups,
  syncColumnIds,
  getPlatformIdGroups,
  sortBySequence,
} from "./workspace/instances.js";
export {
  registerBackgroundHandlers,
  requestBackground,
  notifyConfigChanged,
  onConfigChanged,
} from "./background-messages.js";
export {
  RUNTIME_INFO,
} from "./version.js";
export { normalizeCountry } from "./analytics/context.js";
export {
  ENTRY_SOURCE,
  INSTALL_SOURCE,
  recordDeviceUsage,
  getDeviceActivity,
  shouldReportInstallStatus,
} from "./presence.js";
export { BUILTIN_CONFIG } from "./config/builtin.js";
export { createDailyCache } from "./config/daily-cache.js";
export {
  getSurveyCopy,
  parseInvitation,
  parseSurveys,
  normalizeSurveyHistory,
  trimSurveyHistory,
  getSurveyRecord,
  normalizeFirstUse,
  findSurveyInvitation,
  lastSurveyShownAt,
  buildSurveyUrl,
} from "./survey.js";
export { normalizeFeedbackRecord, recordFeedbackActivity, shouldShowFeedback } from "./feedback.js";
