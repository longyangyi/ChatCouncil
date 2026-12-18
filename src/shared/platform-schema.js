// 校验平台选择器和操作参数。远程配置仅接受已支持的字段和动作。
import { SEND_READY_PROFILES, ATTACHMENT_READY_PROFILES } from "./environment.js";
export const isRecord = (value) => typeof value == `object` && !!value && !Array.isArray(value);
export const isNonEmptyText = (value) => typeof value == `string` && !!value.trim();

export function isHttpUrl(value) {
  if (typeof value != `string`) return false;
  try {
    return [`https:`, `http:`].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}
const isValidDuration = (ms) =>
  typeof ms == `number` && Number.isFinite(ms) && ms >= 0 && ms <= 180000;

export function isSelectorConfig(config, allowShadowDom = false) {
  if (isNonEmptyText(config)) {
    return true;
  }
  return Array.isArray(config)
    ? config.length > 0 && config.every(isNonEmptyText)
    : isRecord(config) &&
        Object.keys(config).every((key) =>
          [
            `selector`,
            `root`,
            `index`,
            `closest`,
            ...(allowShadowDom ? [`inShadowDom`, `shadowRootSelector`] : []),
          ].includes(key),
        ) &&
        (isNonEmptyText(config.selector) ||
          (Array.isArray(config.selector) &&
            config.selector.length > 0 &&
            config.selector.every(isNonEmptyText))) &&
        (config.root === undefined || isNonEmptyText(config.root)) &&
        (config.closest === undefined || isNonEmptyText(config.closest)) &&
        (config.index === undefined ||
          config.index === `last` ||
          (Number.isInteger(config.index) && Number(config.index) >= 0));
}
const hasSelector = (params, allowShadowDom) => isSelectorConfig(params.selector, allowShadowDom);
const hasDataIdSelector = (params, allowShadowDom) =>
  isSelectorConfig(params.selector, allowShadowDom) && isNonEmptyText(params.dataId);
const actionValidators = {
  waitForEnabled: hasSelector,
  waitForElement: hasSelector,
  waitForSendReady: (params) =>
    (params.profile === undefined || SEND_READY_PROFILES.includes(params.profile)) &&
    Object.keys(params).every((key) => [`timeout`, `profile`].includes(key)),
  waitForAttachmentsReady: (params) =>
    ATTACHMENT_READY_PROFILES.includes(params.profile) &&
    (params.stableMs === undefined || isValidDuration(params.stableMs)) &&
    Object.keys(params).every((key) => [`profile`, `timeout`, `stableMs`].includes(key)),
  click: hasSelector,
  clickIfPresent: hasSelector,
  triggerClick: hasSelector,
  clickWhenAppears: hasSelector,
  wait: (params) => isValidDuration(params.duration),
  clickButtonByText: (params) => isNonEmptyText(params.text),
  injectStyle: (params) => isNonEmptyText(params.css),
  setAttribute: (params, allowShadowDom) =>
    isSelectorConfig(params.selector, allowShadowDom) &&
    isNonEmptyText(params.name) &&
    (params.value === undefined || typeof params.value == `string`),
  findAndSetDataId: hasDataIdSelector,
  findParentAndSetDataId: hasDataIdSelector,
  findLastAndSetDataId: (params, allowShadowDom) =>
    (params.rootSelector === undefined || isNonEmptyText(params.rootSelector)) &&
    hasDataIdSelector(params, allowShadowDom),
};

function isKnownAction(type) {
  return typeof type == `string` && Object.hasOwn(actionValidators, type);
}

export function isActionConfig(action, allowShadowDom = false) {
  if (!isRecord(action) || !isKnownAction(action.type) || !isRecord(action.params)) return false;
  const params = action.params;
  return params.timeout !== undefined && !isValidDuration(params.timeout)
    ? false
    : actionValidators[action.type](params, allowShadowDom);
}
const NETWORK_ACTIONS = [
  `block`,
  `allow`,
  `allowAllRequests`,
  `upgradeScheme`,
  `redirect`,
  `modifyHeaders`,
];
const HEADER_OPERATIONS = [`append`, `set`, `remove`];
const RESOURCE_TYPES = [
  `main_frame`,
  `sub_frame`,
  `stylesheet`,
  `script`,
  `image`,
  `font`,
  `object`,
  `xmlhttprequest`,
  `ping`,
  `csp_report`,
  `media`,
  `websocket`,
  `webtransport`,
  `webbundle`,
  `other`,
];

export function isNetworkRule(rule) {
  if (!isRecord(rule) || !isRecord(rule.action) || !isRecord(rule.condition)) return false;
  const action = rule.action;
  if (
    !NETWORK_ACTIONS.includes(String(action.type)) ||
    (action.type === `redirect` && !isRecord(action.redirect))
  )
    return false;
  if (action.type === `modifyHeaders`) {
    if (!Array.isArray(action.requestHeaders) && !Array.isArray(action.responseHeaders))
      return false;
    for (let headers of [action.requestHeaders, action.responseHeaders])
      if (
        headers !== undefined &&
        (!Array.isArray(headers) ||
          !headers.every(
            (header) =>
              isRecord(header) &&
              isNonEmptyText(header.header) &&
              HEADER_OPERATIONS.includes(String(header.operation)) &&
              (header.operation === `remove` || typeof header.value == `string`),
          ))
      )
        return false;
  }
  for (let key of [`resourceTypes`, `excludedResourceTypes`]) {
    const types = rule.condition[key];
    if (
      types !== undefined &&
      (!Array.isArray(types) || !types.every((type) => RESOURCE_TYPES.includes(String(type))))
    )
      return false;
  }
  return true;
}
