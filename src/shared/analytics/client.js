// 原版统计传输器，保留会话周期、参数限制和本地路径脱敏逻辑。
import { STORAGE_KEYS } from "../core.js";
import { createId } from "../environment.js";
import { SESSIONLESS_EVENTS, classifyErrorContext } from "./events.js";
// 本地开发版默认不发送统计，也不在扩展中保存任何第三方统计密钥。
// 如需自有统计，可在初始化时提供接收事件的 transport 回调。
const DEFAULT_ENGAGEMENT_MS = 100;
const SESSION_TIMEOUT_MINUTES = 30;

function analyticsPageLocation(url) {
  return `app://ai-council/`;
}

function redactAnalyticsText(text) {
  return text
    .replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s<>"'`]+/gi, (match) => {
      try {
        const url = new URL(match);
        if ([`http:`, `https:`].includes(url.protocol)) return url.origin + `/`;
      } catch {}
      return analyticsPageLocation(match);
    })
    .replace(/\b[a-z]:[\\/][^\r\n]*/gi, `[local path]`)
    .replace(/(^|[\s("'`=])\\\\[^\r\n]*/g, `$1[local path]`)
    .replace(
      /(^|[\s("'`=])\/(?:Users|home|Applications|Volumes|private|tmp|opt|var|usr|mnt|media|root|snap)\/[^\r\n]*/g,
      `$1[local path]`,
    );
}

function cleanEventParams(params) {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      typeof value == `string`
        ? key === `page_location`
          ? analyticsPageLocation(value)
          : redactAnalyticsText(value)
        : value,
    ]),
  );
}

function warnAboutEventLimits(event, params) {
  const entries = Object.entries(params).filter(([, value]) => value !== undefined);
  if (entries.length > 25) {
    console.warn(`[analytics] ${event} has ${entries.length} parameters; GA4 allows at most 25.`);
  }
  for (let [key, value] of entries) {
    if (typeof value != `string`) continue;
    const length = Array.from(value).length;
    if (length > 100) {
      console.warn(`[analytics] ${event}.${key} has ${length} characters; GA4 allows at most 100.`);
    }
  }
}
const AnalyticsClient = class {
  options;
  clientId;
  session;
  validation;
  constructor(options) {
    this.options = options;
  }
  validateOnly() {
    this.validation ??= (this.options.validateOnly?.() ?? Promise.resolve(false)).catch(
      () => false,
    );
    return this.validation;
  }
  getOrCreateClientId() {
    this.clientId ??= (async () => {
      const stored = await this.options.storage.get(STORAGE_KEYS.clientId);
      if (typeof stored == `string` && stored) return stored;
      const id = createId();
      await this.options.storage.set(STORAGE_KEYS.clientId, id);
      return id;
    })().catch((error) => {
      throw ((this.clientId = undefined), error);
    });
    return this.clientId;
  }
  async readSession() {
    const stored = await this.options.sessionStorage.get(`sessionData`);
    const now = Date.now();
    const session =
      !stored?.timestamp || (now - Number(stored.timestamp)) / 60000 > SESSION_TIMEOUT_MINUTES
        ? {
            session_id: now.toString(),
            timestamp: now,
          }
        : {
            session_id: stored.session_id,
            timestamp: now,
          };
    await this.options.sessionStorage.set(`sessionData`, session);
    return session.session_id;
  }
  getOrCreateSessionId() {
    const pending = this.session ?? this.readSession();
    this.session = pending;
    const clear = () => {
      if (this.session === pending) {
        this.session = undefined;
      }
    };
    pending.then(clear, clear);
    return pending;
  }
  async fireEvent(event, params = {}) {
    if (!this.options.transport) return;
    try {
      const clientId = await this.getOrCreateClientId();
      const sessionless = SESSIONLESS_EVENTS.has(event);
      const engagement = sessionless ? undefined : this.options.engagement?.();
      const context = await this.options.context?.().catch(() => undefined);
      const cleanParams = {
        ...(!sessionless && {
          session_id: await this.getOrCreateSessionId(),
          engagement_time_msec: engagement ?? DEFAULT_ENGAGEMENT_MS,
        }),
        ...cleanEventParams(params),
      };
      if (this.options.development) {
        warnAboutEventLimits(event, cleanParams);
      }
      const payload = {
        client_id: clientId,
        ...context,
        events: [
          {
            name: event,
            params: cleanParams,
          },
        ],
      };
      await this.options.transport(payload, { validateOnly: await this.validateOnly() });
    } catch (error) {
      console.error(`Statistics transport failed`, error);
    }
  }
  firePageViewEvent(title, url, params = {}) {
    return this.fireEvent(`page_view`, {
      page_title: title,
      page_location: url,
      ...params,
    });
  }
  fireErrorEvent(error, params = {}) {
    const source = params.source;
    return this.fireEvent(`extension_error`, {
      message: `Application error`,
      source:
        source === `page` || source === `content script` || source === `service worker`
          ? source
          : `other`,
      error_context: classifyErrorContext(source, params.action),
      ...Object.fromEntries(
        [`client_kind`, `app_version`].flatMap((key) =>
          typeof params[key] == `string` ? [[key, params[key]]] : [],
        ),
      ),
    });
  }
};

export function createAnalyticsClient(options) {
  return new AnalyticsClient(options);
}
