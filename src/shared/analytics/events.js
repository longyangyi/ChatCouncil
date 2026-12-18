// 只接受当前界面使用的事件和固定字段，忽略会话正文、网址及其它额外参数。
import { FRAME_KINDS } from "../delivery.js";

export const EXTERNAL_SEND_METRICS = { input_method: "external" };
// 客户端仍使用此集合判断是否跳过会话上下文，现有事件均不跳过。
export const SESSIONLESS_EVENTS = new Set();

const EVENT_FIELDS = {
  workspace_action: {
    action: ["switch"],
    result: ["success"],
  },
  space_switch: {
    outcome: ["kept", "url_restored", "fresh"],
  },
  panel_readiness: {
    result: ["stalled", "not_recovered", "recovered"],
    frame_state: ["loading", "load_failed", "no_agent", "agent_waiting"],
    page_site: FRAME_KINDS,
    auto_reload: ["reloaded", "interacted", "used", "ineligible"],
  },
};

export function classifyErrorContext(source, action) {
  if (action === `externalSend`) {
    return `external_send`;
  }
  if (action === `sendText`) {
    return `send_transport`;
  }
  return source === `content script` ? `platform_operation` : `other`;
}

export function normalizeProductEvent(event, input) {
  if (!input || typeof input != `object` || !Object.hasOwn(EVENT_FIELDS, event)) return null;
  const params = input;
  const output = {};
  const schema = EVENT_FIELDS[event];
  for (let [key, allowed] of Object.entries(schema)) {
    if (typeof params[key] != `string` || !allowed.includes(params[key])) return null;
    output[key] = params[key];
  }
  if (event === `panel_readiness`) {
    if (params.panel_visible !== 0 && params.panel_visible !== 1) return null;
    output.platform_id =
      typeof params.platform_id === "string" &&
      /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(params.platform_id)
        ? params.platform_id
        : `other`;
    output.panel_visible = params.panel_visible;
    output.login_required = +(params.login_required === 1);
    output.elapsed_ms =
      typeof params.elapsed_ms == `number` && Number.isFinite(params.elapsed_ms)
        ? Math.min(3600000, Math.max(0, Math.round(params.elapsed_ms)))
        : 0;
  }
  return output;
}

export function normalizeBatchResult(value) {
  if (!value || typeof value != `object`) return null;
  const metrics = value;
  if (
    ![`manual`, `external`].includes(metrics.trigger) ||
    ![
      `all_executed`,
      `partial`,
      `none_executed`,
      `no_targets`,
      `preparation_failed`,
      `canceled`,
    ].includes(metrics.batch_outcome) ||
    [`target_count`, `executed_count`, `blocked_count`, `error_count`, `canceled_count`].some(
      (key) => !Number.isSafeInteger(metrics[key]) || metrics[key] < 0 || metrics[key] > 100000,
    ) ||
    metrics.executed_count +
      metrics.blocked_count +
      metrics.error_count +
      metrics.canceled_count !==
      metrics.target_count ||
    [`has_attachments`, `is_first_send`].some((key) => metrics[key] !== 0 && metrics[key] !== 1) ||
    ![`button`, `enter`, `ctrl_enter`, `external`].includes(metrics.input_method) ||
    !Number.isSafeInteger(metrics.platform_count) ||
    metrics.platform_count < 0 ||
    metrics.platform_count > metrics.target_count
  )
    return null;
  const targets = metrics.target_count;
  const executed = metrics.executed_count;
  const canceled = metrics.canceled_count;
  return (metrics.batch_outcome === `no_targets`) != (targets === 0) ||
    (metrics.batch_outcome === `all_executed` && (!targets || executed !== targets)) ||
    (metrics.batch_outcome === `partial` && (!executed || executed === targets)) ||
    (metrics.batch_outcome === `none_executed` && (executed !== 0 || canceled === targets)) ||
    (metrics.batch_outcome === `canceled` && (!targets || canceled !== targets)) ||
    (metrics.batch_outcome === `preparation_failed` &&
      (!targets || metrics.error_count !== targets))
    ? null
    : {
        trigger: metrics.trigger,
        batch_outcome: metrics.batch_outcome,
        target_count: metrics.target_count,
        executed_count: metrics.executed_count,
        blocked_count: metrics.blocked_count,
        error_count: metrics.error_count,
        canceled_count: metrics.canceled_count,
        has_attachments: +(metrics.has_attachments === 1),
        input_method: metrics.input_method,
        platform_count: metrics.platform_count,
        is_first_send: +(metrics.is_first_send === 1),
      };
}
