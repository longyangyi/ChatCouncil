// 生成统计上下文，对工作区数量等数据进行分组，短时间内复用查询结果。
import { resolveLanguage } from "../locale.js";
import { parseAttribution } from "./attribution.js";
import { STORAGE_KEYS } from "../core.js";
const LEGACY_INSTALL_WEEK = `pre-2.8.1`;
const normalizeContextText = (value, fallback = `unknown`) =>
  typeof value == `string` && /^[\w./+-]{1,36}$/.test(value) ? value : fallback;

function countBucket(count) {
  if (!Number.isFinite(count) || count <= 0) {
    return `0`;
  }
  if (count === 1) {
    return `1`;
  }
  if (count <= 3) {
    return `2-3`;
  }
  return count <= 9 ? `4-9` : `10+`;
}

export function getInstallWeek(timestamp) {
  const date = new Date(timestamp);
  const utc = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(utc.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((utc.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, `0`)}`;
}

export function normalizeCountry(country) {
  return typeof country == `string` && /^[A-Z]{2}$/.test(country) && country !== `XX`
    ? country
    : undefined;
}

function buildContext(host, options) {
  const systemLanguage = typeof host.system_language == `string` ? host.system_language : ``;
  const uiLanguage = resolveLanguage(options.language, systemLanguage);
  const locale = normalizeContextText(systemLanguage.replace(/_/g, `-`));
  const country = normalizeCountry(options.country);
  const attribution = parseAttribution(options.attribution);
  const properties = {
    client_kind: normalizeContextText(host.client_kind),
    app_version: normalizeContextText(host.app_version),
    browser_name: normalizeContextText(host.browser.toLowerCase()),
    ui_language: uiLanguage,
    time_zone: normalizeContextText(options.timeZone),
    interface_mode: normalizeContextText(options.interfaceMode),
    send_bar_position: normalizeContextText(options.sendBarPosition),
    theme_mode: normalizeContextText(options.themeMode),
    col_max_count: Number.isInteger(options.colMaxCount) ? String(options.colMaxCount) : `unknown`,
    keep_spaces_alive: options.keepSpacesAlive === false ? `off` : `on`,
    workspace_count: countBucket(options.workspaceCount),
    saved_conv_count: countBucket(options.savedConversationCount),
    install_week:
      typeof options.installWeek == `string` && /^\d{4}-W\d{2}$/.test(options.installWeek)
        ? options.installWeek
        : LEGACY_INSTALL_WEEK,
    acq_source: attribution?.source ?? `unknown`,
    acq_medium: attribution?.medium ?? `unknown`,
    acq_campaign: attribution?.campaign ?? `unknown`,
  };
  return {
    device: {
      category: `desktop`,
      language: locale,
      operating_system: normalizeContextText(host.operating_system),
      browser: normalizeContextText(host.browser),
      browser_version: normalizeContextText(host.browser_version),
    },
    ...(country
      ? {
          user_location: {
            country_id: country,
          },
        }
      : {}),
    user_properties: Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [
        key,
        {
          value,
        },
      ]),
    ),
  };
}
const MAX_ENGAGEMENT_MS = 1800000;

export function createEngagementTimer(now = () => Date.now()) {
  let started;
  let elapsed = 0;
  return {
    setActive(active) {
      if (active && started === undefined) {
        started = now();
      } else {
        if (!active && started !== undefined) {
          elapsed += now() - started;
          started = undefined;
        }
      }
    },
    take() {
      const timestamp = now();
      const duration = elapsed + (started === undefined ? 0 : timestamp - started);
      elapsed = 0;
      if (started !== undefined) {
        started = timestamp;
      }
      return Math.min(MAX_ENGAGEMENT_MS, Math.max(0, Math.round(duration)));
    },
  };
}
const CONTEXT_TTL_MS = 30000;
const arrayLength = (items) => (Array.isArray(items) ? items.length : 0);
const getProperty = (object, key) =>
  object && typeof object == `object` ? object[key] : undefined;

function getTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return;
  }
}

export function createContextProvider({ storage, host, now = Date.now }) {
  let cache;
  const load = async () => {
    const [options, saved, installWeek, country, attribution] = await Promise.all([
      storage.get(STORAGE_KEYS.options),
      storage.get(STORAGE_KEYS.savedConversations),
      storage.get(STORAGE_KEYS.installWeek),
      storage.get(STORAGE_KEYS.telemetryCountry),
      storage.get(STORAGE_KEYS.attribution),
    ]);
    return buildContext(host, {
      language: getProperty(options, `language`),
      interfaceMode:
        getProperty(options, `migratedFromClassic`) === true ? `classic_migrated` : `workspace`,
      sendBarPosition: getProperty(options, `sendBarPosition`),
      themeMode: getProperty(options, `themeMode`),
      colMaxCount: getProperty(options, `colMaxCount`),
      keepSpacesAlive: getProperty(options, `keepSpacesAlive`),
      workspaceCount: arrayLength(getProperty(options, `layoutPresets`)),
      savedConversationCount: arrayLength(getProperty(saved, `records`)),
      installWeek,
      country,
      attribution,
      timeZone: getTimeZone(),
    });
  };
  const getContext = () => {
    const timestamp = now();
    if (!cache || timestamp - cache.at >= CONTEXT_TTL_MS) {
      const context = load();
      cache = {
        at: timestamp,
        context,
      };
      context.catch(() => {
        if (cache?.context === context) {
          cache = undefined;
        }
      });
    }
    return cache.context;
  };
  getContext.invalidate = () => {
    cache = undefined;
  };
  return getContext;
}

export async function cacheTelemetryCountry({ storage, fetchAppInfo, onStored, timeoutMs = 3000 }) {
  let timer;
  try {
    if (normalizeCountry(await storage.get(STORAGE_KEYS.telemetryCountry))) return;
    const country = normalizeCountry(
      getProperty(
        await Promise.race([
          fetchAppInfo(),
          new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(Error(`App info timed out`)), timeoutMs);
          }),
        ]),
        `country`,
      ),
    );
    if (!country) return;
    await storage.set(STORAGE_KEYS.telemetryCountry, country);
    onStored?.();
  } catch {
  } finally {
    clearTimeout(timer);
  }
}
