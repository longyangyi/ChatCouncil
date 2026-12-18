// 装载扩展内置的 V2 平台配置前检查结构和运行时兼容性。
import {
  isRecord,
  isNonEmptyText,
  isHttpUrl,
  isAutomationScope,
  isSelectorConfig,
  isActionConfig,
  isNetworkRule,
} from "../core.js";
import {
  compareVersions,
  INPUT_METHODS,
  SEND_METHODS,
  ATTACH_METHODS,
  SELECTOR_FIELDS,
  ACTION_FIELDS,
} from "../environment.js";
import { isReplyExtractionConfig } from "../reply-validation.js";
const isConfigRevision = (revision) =>
  typeof revision == `string` && /^\d+$/.test(revision) && Number.isSafeInteger(Number(revision));
const isVersion = (version) => typeof version == `string` && /^\d+\.\d+\.\d+$/.test(version);

function validateSchema(config) {
  if (!isRecord(config) || config.schemaVersion !== 2)
    throw Error(`Unsupported config schema; expected V2`);
  if (!isVersion(config.minExtensionVersion)) throw Error(`Invalid minimum extension version`);
}

function checkConfigCompatibility(config, runtimeVersion) {
  validateSchema(config);
  if (compareVersions(runtimeVersion, config.minExtensionVersion) < 0)
    throw Error(`Config requires extension ${config.minExtensionVersion} or newer`);
}
const PLATFORM_METHODS = {
  inputMethod: INPUT_METHODS,
  firefoxInputMethod: INPUT_METHODS,
  sendMethod: SEND_METHODS,
  attachMethod: ATTACH_METHODS,
};
const PLATFORM_FIELDS = new Set([
  `id`,
  `url`,
  `automation`,
  `compatibility`,
  `discovery`,
  `networkRules`,
  `replyExtraction`,
  ...Object.keys(PLATFORM_METHODS),
  ...SELECTOR_FIELDS,
  ...ACTION_FIELDS,
]);

// 附件就绪检查只适用于附带文件的操作，发送就绪检查同时适用于纯文本。
function isAllowedAction(field, action) {
  if (!isActionConfig(action)) return false;
  if (action.type === "waitForAttachmentsReady") return field === "fileSendActions";
  if (action.type === "waitForSendReady")
    return field === "sendActions" || field === "fileSendActions";
  return true;
}

function validateApp(app, appIds) {
  if (!isRecord(app) || !isNonEmptyText(app.id) || appIds.has(app.id) || !isNonEmptyText(app.url))
    throw Error(`Invalid or duplicate app`);
  if (!isHttpUrl(app.url)) throw Error(`Invalid URL for ${app.id}`);
  if (app.automation !== undefined && !isAutomationScope(app.automation))
    throw Error(`Invalid automation scope for ${app.id}`);
  appIds.add(app.id);
  if (app.replyExtraction !== undefined && !isReplyExtractionConfig(app.replyExtraction))
    throw Error(`Invalid reply extraction for ${app.id}`);
  if (Object.keys(app).some((key) => !PLATFORM_FIELDS.has(key)))
    throw Error(`Unsupported config field for ${app.id}`);
  for (let [field, allowed] of Object.entries(PLATFORM_METHODS))
    if (app[field] !== undefined && !allowed.includes(app[field]))
      throw Error(`Invalid ${field} for ${app.id}`);
  for (let field of SELECTOR_FIELDS)
    if (app[field] !== undefined && !isSelectorConfig(app[field]))
      throw Error(`Invalid ${field} for ${app.id}`);
  for (const field of ACTION_FIELDS) {
    if (app[field] === undefined) continue;
    if (
      !Array.isArray(app[field]) ||
      !app[field].every((action) => isAllowedAction(field, action))
    ) {
      throw Error(`Unsupported ${field} for ${app.id}`);
    }
  }
  if (app.compatibility !== undefined && app.compatibility !== `unavailable`)
    throw Error(`Invalid compatibility for ${app.id}`);
  if (
    app.discovery !== undefined &&
    (!isRecord(app.discovery) ||
      Object.keys(app.discovery).some((key) => key !== `sendButton`) ||
      (app.discovery.sendButton !== undefined && typeof app.discovery.sendButton != `boolean`))
  )
    throw Error(`Invalid discovery for ${app.id}`);
  if (
    app.networkRules !== undefined &&
    (!Array.isArray(app.networkRules) || !app.networkRules.every(isNetworkRule))
  )
    throw Error(`Invalid network rules for ${app.id}`);
}

/** 不注册未通过校验的平台配置。 */
export function validatePlatformConfig(config, runtimeVersion) {
  checkConfigCompatibility(config, runtimeVersion);
  if (!isConfigRevision(config.version)) throw Error(`Invalid config revision`);
  if (
    !Array.isArray(config.chatApps) ||
    !config.chatApps.length ||
    !Array.isArray(config.chatGroups)
  )
    throw Error(`Invalid config apps or groups`);
  const appIds = new Set();
  for (let app of config.chatApps) {
    validateApp(app, appIds);
  }
  const groupIds = new Set();
  for (let group of config.chatGroups) {
    if (
      !isRecord(group) ||
      !isNonEmptyText(group.id) ||
      groupIds.has(group.id) ||
      !Array.isArray(group.chatAppIds) ||
      !group.chatAppIds.every((id) => typeof id == `string` && appIds.has(id))
    )
      throw Error(`Invalid config group`);
    groupIds.add(group.id);
  }
}

export function isAppInfo(info) {
  try {
    validateSchema(info);
    return isVersion(info.version) && isConfigRevision(info.configVersion);
  } catch {
    return false;
  }
}
