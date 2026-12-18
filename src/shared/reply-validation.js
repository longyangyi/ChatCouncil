// 校验提取回答的请求、配置与结果。false 表示此站点禁用回答提取。
export const MAX_REPLY_LENGTH = 1000000;
export const REPLY_CAPTURE_TIMEOUT_MS = 5000;
export const REPLY_COPY_TIMEOUT_MS = 6000;
export const REPLY_REQUEST_TIMEOUT_MS = 10000;

export function isReplyRequest(value) {
  if (!value || typeof value != `object`) return false;
  const requestId = value.requestId;
  return typeof requestId == `string` && /^[\w-]{1,80}$/.test(requestId);
}
const isValidSelectorText = (selector) =>
  typeof selector == `string` && !!selector.trim() && selector.length <= 2048;

function isCopyMenuConfig(value) {
  if (!value || typeof value != `object` || Array.isArray(value)) return false;
  const config = value;
  const keys = Object.keys(config);
  return (
    keys.every((key) => [`triggerSelector`, `itemSelector`, `ownerAttribute`].includes(key)) &&
    isValidSelectorText(config.triggerSelector) &&
    isValidSelectorText(config.itemSelector) &&
    (config.ownerAttribute === undefined
      ? keys.length === 2
      : typeof config.ownerAttribute == `string` &&
        /^data-[a-z][a-z0-9-]{0,63}$/.test(config.ownerAttribute))
  );
}

export function isReplyExtractionConfig(config) {
  if (config === false) return true;
  if (!config || typeof config != `object` || Array.isArray(config)) return false;
  const fields = [`answerSelector`, `contentSelector`, `copyButtonSelector`, `excludeSelector`];
  const entries = Object.entries(config);
  return (
    entries.length > 0 &&
    entries.every(([key, value]) =>
      key === `copyMenu`
        ? isCopyMenuConfig(value)
        : fields.includes(key) && isValidSelectorText(value),
    )
  );
}

export function isReplyResult(value) {
  if (!value || typeof value != `object`) return false;
  const result = value;
  if (`fallback` in result && result.fallback !== true) {
    return false;
  }
  return result.ok === true
    ? typeof result.text == `string` &&
        !!result.text.trim() &&
        result.text.length <= 1000000 &&
        (result.source === `nativeCopy` || result.source === `dom`)
    : result.ok === false &&
        typeof result.error == `string` &&
        [`notFound`, `ambiguous`, `changed`, `tooLarge`, `unavailable`].includes(result.error);
}
