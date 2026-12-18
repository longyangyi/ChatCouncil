// 后台和界面共用的事件接口及发送结果标准化。
import { FRAME_STATES } from "../delivery.js";
import { normalizeBatchResult, normalizeProductEvent } from "./events.js";
let analyticsHost;
let clientContext;

export function setClientContext(context) {
  clientContext = {
    ...context,
  };
}
const withClientContext = (params) => ({
  ...Object.fromEntries(
    Object.entries(params ?? {}).filter(([key]) => key !== `os` && key !== `browser`),
  ),
  ...(clientContext && {
    client_kind: clientContext.client_kind,
    app_version: clientContext.app_version,
  }),
});

export function setAnalyticsHost(host) {
  analyticsHost = host;
}

function requireAnalyticsHost() {
  if (!analyticsHost) throw Error(`Analytics host has not been configured`);
  return analyticsHost;
}
export const analytics = {
  async getOrCreateClientId() {
    return requireAnalyticsHost().getOrCreateClientId();
  },
  async getOrCreateSessionId() {
    return requireAnalyticsHost().getOrCreateSessionId();
  },
  async fireEvent(event, params) {
    await analyticsHost?.fireEvent(event, withClientContext(params));
  },
  async firePageViewEvent(title, url, params) {
    await analyticsHost?.firePageViewEvent(title, url, withClientContext(params));
  },
  async fireErrorEvent(error, params) {
    await analyticsHost?.fireErrorEvent(error, withClientContext(params));
  },
};
const EXECUTION_FAILURES = [
  `editor_not_found`,
  `fill_rejected`,
  `button_not_found`,
  `button_disabled`,
  `upload_input_missing`,
  `upload_rejected`,
  `action_failed`,
  `other`,
];
const TRANSPORT_FAILURES = [
  `none`,
  `not_dispatched`,
  `frame_unbound`,
  `frame_timeout`,
  `agent_error`,
  `page_changed`,
  `agent_not_ready`,
  `frame_unreachable`,
];
const FAILURE_DETAILS = [...EXECUTION_FAILURES, ...TRANSPORT_FAILURES];

export function getPanelWidthBucket(width) {
  if (typeof width != `number` || !Number.isFinite(width) || width <= 0) {
    return `none`;
  }
  if (width < 480) {
    return `lt480`;
  }
  if (width < 768) {
    return `480_767`;
  }
  return width < 1200 ? `768_1199` : `gte1200`;
}

export function normalizePageLanguage(locale) {
  if (typeof locale != `string`) return `none`;
  const primary = locale.trim().toLowerCase().split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(primary) ? primary : `none`;
}
const isStringIn = (value, choices) => typeof value == `string` && choices.includes(value);
const normalizeDuration = (ms) =>
  typeof ms == `number` && Number.isFinite(ms) ? Math.min(3600000, Math.max(0, Math.round(ms))) : 0;

export function normalizeSendResult(value) {
  if (!value || typeof value != `object`) return null;
  const metrics = value;
  if (
    metrics.schema_version !== 3 ||
    !isStringIn(metrics.config_type, [`builtin`, `custom`, `unknown`]) ||
    !isStringIn(metrics.trigger, [`manual`, `external`]) ||
    !isStringIn(metrics.outcome, [`executed`, `blocked`, `error`, `canceled`]) ||
    !isStringIn(metrics.phase, [
      `preparation`,
      `readiness`,
      `transport`,
      `input`,
      `fill`,
      `attach`,
      `send`,
      `completed`,
    ]) ||
    !isStringIn(metrics.error_code, [
      `none`,
      `not_ready`,
      `load_failed`,
      `timeout`,
      `send_failed`,
      `attach_failed`,
      `target_removed`,
      `preparation_failed`,
      `canceled`,
      `unknown`,
    ]) ||
    !isStringIn(metrics.readiness, [`ready`, `waiting`, `loading`, `load_failed`])
  )
    return null;
  const flag = (value) => +(value === 1);
  return {
    schema_version: 3,
    platform_id:
      metrics.config_type === `custom`
        ? `custom`
        : typeof metrics.platform_id == `string` &&
            /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(metrics.platform_id)
          ? metrics.platform_id
          : `other`,
    config_type: metrics.config_type,
    config_version:
      typeof metrics.config_version == `string` && /^\d{1,32}$/.test(metrics.config_version)
        ? metrics.config_version
        : `unknown`,
    trigger: metrics.trigger,
    outcome: metrics.outcome,
    phase: metrics.phase,
    error_code: metrics.error_code,
    readiness: metrics.readiness,
    ready_seen: flag(metrics.ready_seen),
    ready_at_dispatch: flag(metrics.ready_at_dispatch),
    has_attachments: flag(metrics.has_attachments),
    duration_ms: normalizeDuration(metrics.duration_ms),
    execution_ms: normalizeDuration(metrics.execution_ms),
    execution_reported: flag(metrics.execution_reported),
    page_lang: normalizePageLanguage(metrics.page_lang),
    panel_width: isStringIn(metrics.panel_width, [
      `lt480`,
      `480_767`,
      `768_1199`,
      `gte1200`,
      `none`,
    ])
      ? metrics.panel_width
      : `none`,
    failure_detail:
      typeof metrics.failure_detail == `string` && FAILURE_DETAILS.includes(metrics.failure_detail)
        ? metrics.failure_detail
        : `other`,
    frame_state: isStringIn(metrics.frame_state, FRAME_STATES) ? metrics.frame_state : `unknown`,
  };
}
const utcDateKey = () => {
  const today = new Date();
  return `${today.getUTCFullYear()}-${today.getUTCMonth() + 1}-${today.getUTCDate()}`;
};
export const tracker = {
  sendResult(data) {
    const params = normalizeSendResult(data);
    return params ? analytics.fireEvent(`send_result`, params) : Promise.resolve();
  },
  sendBatch(data) {
    const params = normalizeBatchResult(data);
    return params ? analytics.fireEvent(`send_batch_result`, params) : Promise.resolve();
  },
  product(event, data) {
    const params = normalizeProductEvent(event, data);
    return params ? analytics.fireEvent(event, params) : Promise.resolve();
  },
  action(actionId, { input = `pointer`, target } = {}) {
    return this.product(`ui_action`, {
      action_id: actionId,
      input,
      target,
    });
  },
  pageInitialize(entry = `direct`) {
    const recordView = () =>
      analytics.firePageViewEvent(`AI评审团`, document.location.href, {
        entry,
      });
    if (document.readyState === `complete`) {
      recordView();
    } else {
      window.addEventListener(`load`, recordView, {
        once: true,
      });
    }
    let lastDay = utcDateKey();
    setInterval(() => {
      const day = utcDateKey();
      if (day !== lastDay) {
        recordView();
        lastDay = day;
      }
    }, 60000);
    window.addEventListener(`unhandledrejection`, (event) => {
      analytics.fireErrorEvent(event.reason, {
        source: `page`,
      });
    });
  },
  error(error, source, context) {
    analytics.fireErrorEvent(error, {
      source,
      ...context,
    });
  },
};
