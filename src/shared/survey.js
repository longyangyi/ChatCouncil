// 问卷配置、邀请展示历史、间隔与本地化文案。
import { Language } from "./locale.js";
const SURVEY_TEXT_LIMITS = {
  title: 100,
  content: 500,
  extra: 200,
};
const SURVEY_LANGUAGES = Object.values(Language).filter((language) => language !== Language.System);

function parseSurveyText(value) {
  if (!isSurveyObject(value)) return null;
  const result = {};
  for (let key of Object.keys(SURVEY_TEXT_LIMITS)) {
    const text = value[key];
    if (
      typeof text != `string` ||
      !text.trim() ||
      Array.from(text).length > SURVEY_TEXT_LIMITS[key] ||
      /[\u0000-\u001f\u007f]/.test(text)
    )
      return null;
    result[key] = text.trim();
  }
  return result;
}

function parseSurveyTranslations(value) {
  if (!isSurveyObject(value)) return;
  const result = {};
  for (let language of SURVEY_LANGUAGES) {
    const copy = parseSurveyText(value[language]);
    if (copy) {
      result[language] = copy;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

export function getSurveyCopy(invitation, language) {
  return SURVEY_LANGUAGES.includes(language) ? invitation.copy?.[language] : undefined;
}
const DAY_DURATION_MS = 86400000;
const MAX_SURVEY_RECORDS = 50;
const SURVEY_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const SURVEY_CLIENTS = [`extension`, `desktop`];
const isSurveyObject = (value) => !!value && typeof value == `object` && !Array.isArray(value);
const isSurveyId = (value) => typeof value == `string` && SURVEY_ID_PATTERN.test(value);
const boundedInteger = (value, min, max) =>
  typeof value == `number` && Number.isSafeInteger(value) && value >= min && value <= max
    ? value
    : undefined;

export function parseInvitation(value) {
  if (
    !isSurveyObject(value) ||
    !isSurveyId(value.id) ||
    (value.invite !== `general` && value.invite !== `activation`)
  )
    return null;
  const readNumber = (key, min, max) =>
    value[key] === undefined ? null : boundedInteger(value[key], min, max);
  const minUseDays = readNumber(`minUseDays`, 0, 100000);
  const maxUseDays = readNumber(`maxUseDays`, 0, 100000);
  const minSends = readNumber(`minSends`, 0, 100000);
  const maxSends = readNumber(`maxSends`, 0, 100000);
  const maxShows = readNumber(`maxShows`, 1, 10);
  const intervalDays = readNumber(`intervalDays`, 1, 90);
  if (
    [minUseDays, maxUseDays, minSends, maxSends, maxShows, intervalDays].includes(undefined) ||
    (maxUseDays ?? Infinity) < (minUseDays ?? 0) ||
    (maxSends ?? Infinity) < (minSends ?? 0)
  )
    return null;
  const copy = parseSurveyTranslations(value.copy);
  let clients = SURVEY_CLIENTS;
  if (value.clients !== undefined) {
    if (
      !Array.isArray(value.clients) ||
      !value.clients.length ||
      value.clients.some((client) => !SURVEY_CLIENTS.includes(client))
    )
      return null;
    clients = SURVEY_CLIENTS.filter((client) => value.clients.includes(client));
  }
  return {
    id: value.id,
    invite: value.invite,
    clients,
    minUseDays: minUseDays ?? 0,
    ...(maxUseDays === null
      ? {}
      : {
          maxUseDays,
        }),
    minSends: minSends ?? 0,
    ...(maxSends === null
      ? {}
      : {
          maxSends,
        }),
    maxShows: maxShows ?? 3,
    intervalDays: intervalDays ?? 7,
    ...(copy
      ? {
          copy,
        }
      : {}),
  };
}

export function parseSurveys(info) {
  const surveys = isSurveyObject(info) && isSurveyObject(info.surveys) ? info.surveys : {};
  const seen = new Set();
  const invitations = [];
  for (let value of Array.isArray(surveys.invitations) ? surveys.invitations.slice(0, 10) : []) {
    const invitation = parseInvitation(value);
    if (invitation && !seen.has(invitation.id)) {
      seen.add(invitation.id);
      invitations.push(invitation);
    }
  }
  return {
    invitations,
    ...(isSurveyId(surveys.uninstall)
      ? {
          uninstall: surveys.uninstall,
        }
      : {}),
  };
}

function parseSurveyRecord(value) {
  const record = isSurveyObject(value) ? value : {};
  const number = (key) => boundedInteger(record[key], 0, 2 ** 53 - 1) ?? 0;
  return {
    shownCount: number(`shownCount`),
    lastShownAt: number(`lastShownAt`),
    status: record.status === `opened` || record.status === `dismissed` ? record.status : `pending`,
  };
}

export function normalizeSurveyHistory(value, legacy) {
  const history = {};
  if (isSurveyObject(value))
    for (let [id, record] of Object.entries(value)) {
      if (isSurveyId(id)) {
        history[id] = parseSurveyRecord(record);
      }
    }
  else {
    if (isSurveyObject(legacy) && isSurveyId(legacy.surveyId)) {
      history[legacy.surveyId] = parseSurveyRecord(legacy);
    }
  }
  return history;
}

export function trimSurveyHistory(history) {
  const entries = Object.entries(history);
  return entries.length <= MAX_SURVEY_RECORDS
    ? history
    : Object.fromEntries(
        entries
          .sort(([, left], [, right]) => right.lastShownAt - left.lastShownAt)
          .slice(0, MAX_SURVEY_RECORDS),
      );
}
export const getSurveyRecord = (history, id) =>
  history[id] ?? {
    shownCount: 0,
    lastShownAt: 0,
    status: `pending`,
  };

export function normalizeFirstUse(timestamp) {
  return typeof timestamp == `number` && Number.isSafeInteger(timestamp) && timestamp > 0
    ? timestamp
    : 0;
}
const daysSince = (firstUsedAt, now = Date.now()) =>
  Math.max(0, Math.floor((now - firstUsedAt) / DAY_DURATION_MS));

function isEligibleForSurvey(
  invitation,
  record,
  { client, firstUsedAt, sendCount },
  now = Date.now(),
) {
  if (!invitation.clients.includes(client) || firstUsedAt <= 0) return false;
  const days = daysSince(firstUsedAt, now);
  return (
    days >= invitation.minUseDays &&
    days <= (invitation.maxUseDays ?? Infinity) &&
    sendCount >= invitation.minSends &&
    sendCount <= (invitation.maxSends ?? Infinity) &&
    record.status === `pending` &&
    record.shownCount < invitation.maxShows &&
    (record.shownCount === 0 ||
      now - record.lastShownAt >= invitation.intervalDays * DAY_DURATION_MS)
  );
}

export function findSurveyInvitation(invitations, history, context, now = Date.now()) {
  return (
    invitations.find(
      (invitation) =>
        now -
          Math.max(
            0,
            ...Object.entries(history)
              .filter(([id]) => id !== invitation.id)
              .map(([, record]) => record.lastShownAt),
          ) >=
          604800000 &&
        isEligibleForSurvey(invitation, getSurveyRecord(history, invitation.id), context, now),
    ) ?? null
  );
}
export const lastSurveyShownAt = (history) =>
  Math.max(0, ...Object.values(history).map((record) => record.lastShownAt));

function surveyAgeBucket(firstUsedAt, now = Date.now()) {
  if (firstUsedAt <= 0) return `none`;
  const days = daysSince(firstUsedAt, now);
  if (days === 0) {
    return `d0`;
  }
  if (days <= 3) {
    return `d1-3`;
  }
  if (days <= 7) {
    return `d4-7`;
  }
  return days <= 30 ? `d8-30` : `d31p`;
}

function surveySendBucket(count) {
  if (count <= 0) {
    return `s0`;
  }
  if (count <= 9) {
    return `s1-9`;
  }
  return count <= 49 ? `s10-49` : `s50p`;
}

export function buildSurveyUrl(id, language, baseUrl, context) {
  const url = new URL(`/survey/${encodeURIComponent(id)}`, baseUrl);
  const locale = Object.values(Language).find(
    (lang) => lang !== Language.System && lang === language,
  );
  url.searchParams.set(`lang`, locale ?? Language.English);
  url.searchParams.set(`src`, context.source);
  url.searchParams.set(`client`, context.client);
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(context.appVersion)) {
    url.searchParams.set(`v`, context.appVersion);
  }
  url.searchParams.set(`age`, surveyAgeBucket(context.firstUsedAt, context.now));
  url.searchParams.set(`sends`, surveySendBucket(context.sendCount));
  return url.href;
}
