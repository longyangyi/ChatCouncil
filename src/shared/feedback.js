// 本地反馈提示的发送次数、活跃天数与展示间隔。
const nonnegativeCount = (count, min = 0) =>
  typeof count == `number` && Number.isSafeInteger(count) && count >= min ? count : 0;

export function normalizeFeedbackRecord(value) {
  const record = value && typeof value == `object` ? value : {};
  const shownAt =
    typeof record.lastTipShow == `string` ? Date.parse(record.lastTipShow) : record.lastTipShow;
  return {
    lastTipShow:
      typeof shownAt == `number` && Number.isSafeInteger(shownAt) && shownAt > 0 ? shownAt : 0,
    tipShowCount: nonnegativeCount(record.tipShowCount, -1),
    sendCount: nonnegativeCount(record.sendCount),
    activeDays: nonnegativeCount(record.activeDays),
    lastActiveDay:
      typeof record.lastActiveDay == `string` && /^\d{4}-\d{2}-\d{2}$/.test(record.lastActiveDay)
        ? record.lastActiveDay
        : ``,
  };
}

function localDateKey(timestamp = Date.now()) {
  const date = new Date(timestamp);
  const pad = (value) => String(value).padStart(2, `0`);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function recordFeedbackActivity(record, now = Date.now()) {
  const day = localDateKey(now);
  return {
    ...record,
    sendCount: record.sendCount + 1,
    activeDays: record.lastActiveDay === day ? record.activeDays : record.activeDays + 1,
    lastActiveDay: day,
  };
}

export function shouldShowFeedback(record, now = Date.now()) {
  return (
    record.sendCount >= 10 &&
    record.activeDays >= 3 &&
    hasFeedbackQuota(record) &&
    (record.lastTipShow === 0 || now - record.lastTipShow >= 1209600000)
  );
}

function hasFeedbackQuota(record) {
  return record.tipShowCount >= 0 && record.tipShowCount < 3;
}
