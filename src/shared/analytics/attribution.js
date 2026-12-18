// 来源标识白名单和规范化。
export const ATTRIBUTION_METHODS = [
  `website_handoff`,
  `store_only`,
  `website_download`,
  `self_reported`,
];
export const SELF_REPORTED_SOURCES = [`x`, `youtube`, `search`, `friend`, `store`, `other`];
const ATTRIBUTION_PATTERN = /^[a-z0-9._-]{1,36}$/;
const isAttributionToken = (token) => typeof token == `string` && ATTRIBUTION_PATTERN.test(token);

export function parseAttribution(value) {
  if (!value || typeof value != `object`) return null;
  const record = value;
  return !ATTRIBUTION_METHODS.includes(record.method) ||
    ![record.source, record.medium, record.campaign].every(isAttributionToken)
    ? null
    : {
        source: record.source,
        medium: record.medium,
        campaign: record.campaign,
        method: record.method,
      };
}
export const toAttributionParams = (attribution) => ({
  acq_source: attribution.source,
  acq_medium: attribution.medium,
  acq_campaign: attribution.campaign,
  method: attribution.method,
});

export function parseAttributionParams(value) {
  if (!value || typeof value != `object`) return null;
  const params = value;
  const attribution = parseAttribution({
    source: params.acq_source,
    medium: params.acq_medium,
    campaign: params.acq_campaign,
    method: params.method,
  });
  return attribution && toAttributionParams(attribution);
}

export function parseWebsiteAttribution(value) {
  if (!value || typeof value != `object`) return null;
  const data = value;
  return isAttributionToken(data.source)
    ? {
        source: data.source,
        medium: isAttributionToken(data.medium) ? data.medium : `none`,
        campaign: isAttributionToken(data.campaign) ? data.campaign : `none`,
        method: `website_handoff`,
      }
    : null;
}
export const STORE_ATTRIBUTION = {
  source: `store`,
  medium: `none`,
  campaign: `none`,
  method: `store_only`,
};
export const createSelfReportedAttribution = (source) => ({
  source,
  medium: `none`,
  campaign: `none`,
  method: `self_reported`,
});

export function canReportAttribution(value) {
  const attribution = parseAttribution(value);
  return (
    !attribution ||
    attribution.method === `store_only` ||
    attribution.method === `website_download` ||
    (attribution.method === `website_handoff` && attribution.source === `direct`)
  );
}

export function getAttributionAttempts(value) {
  const attempts = value && typeof value == `object` ? value.attempts : 0;
  return Number.isInteger(attempts) && attempts > 0 ? attempts : 0;
}
