// 总结区可以作为独立列或标签页。参与者按平台 ID 和出现序号区分。
export const SUMMARY_ID = `summary`;
const DEFAULT_SUMMARY_PLACEMENT = {
  kind: `column`,
  side: `right`,
};
const DEFAULT_SUMMARY = {
  open: false,
  placement: DEFAULT_SUMMARY_PLACEMENT,
};
const MAX_SUMMARY_PARTICIPANTS = 8;

export function normalizeSummaryParticipants(value) {
  if (!Array.isArray(value)) return;
  const seen = new Set();
  const participants = [];
  for (let item of value) {
    if (!item || typeof item != `object`) continue;
    const { appId, nth } = item;
    if (typeof appId != `string` || !appId) continue;
    const occurrence = Number.isSafeInteger(nth) && nth > 0 ? nth : 0;
    const key = `${appId}\n${occurrence}`;
    if (
      !seen.has(key) &&
      (seen.add(key),
      participants.push(
        occurrence
          ? {
              appId,
              nth: occurrence,
            }
          : {
              appId,
            },
      ),
      participants.length >= MAX_SUMMARY_PARTICIPANTS)
    )
      break;
  }
  return participants;
}
const isSummaryWeight = (weight) =>
  typeof weight == `number` && Number.isFinite(weight) && weight > 0 && weight < 1;

export function normalizeSummary(value, columns) {
  if (!value || typeof value != `object`) return DEFAULT_SUMMARY;
  const state = value;
  const saved = state.placement;
  let placement = DEFAULT_SUMMARY_PLACEMENT;
  if (saved?.kind === `column` && (saved.side === `left` || saved.side === `right`)) {
    placement = {
      kind: `column`,
      side: saved.side,
    };
  } else {
    if (
      saved?.kind === `tab` &&
      typeof saved.columnId == `string` &&
      columns.includes(saved.columnId)
    ) {
      placement = {
        kind: `tab`,
        columnId: saved.columnId,
        index: Number.isSafeInteger(saved.index) && saved.index >= 0 ? saved.index : 0,
      };
    }
  }
  const participants = normalizeSummaryParticipants(state.participants);
  return {
    open: state.open === true,
    placement,
    ...(isSummaryWeight(state.weight)
      ? {
          weight: state.weight,
        }
      : {}),
    ...(participants
      ? {
          participants,
        }
      : {}),
  };
}
export const isDefaultSummary = (state) =>
  !state.open &&
  state.weight === undefined &&
  !state.participants &&
  JSON.stringify(state.placement) === JSON.stringify(DEFAULT_SUMMARY_PLACEMENT);

export function calculateSummaryLayout(
  available,
  { weight, atStart, gridColumns },
  minWidth = 260,
) {
  const total = Number.isFinite(available) && available > 0 ? available : 0;
  const count = Math.max(1, Math.floor(gridColumns) || 1);
  let width = total * (isSummaryWeight(weight) ? weight : 1 / (count + 1));
  const minimum = minWidth;
  const maximum = total - count * minWidth;
  if (maximum >= minimum) {
    width = Math.min(maximum, Math.max(minimum, width));
  }
  const gridWidth = total - width;
  return atStart
    ? {
        start: 0,
        width,
        gridStart: width,
        gridWidth,
      }
    : {
        start: gridWidth,
        width,
        gridStart: 0,
        gridWidth,
      };
}

export function canResizeSummary(layout, { gridColumns }, minWidth = 260) {
  const count = Math.max(1, Math.floor(gridColumns) || 1);
  return layout.width > minWidth || layout.gridWidth > count * minWidth;
}

export function resizeSummaryWeight(layout, delta, { atStart, gridColumns }, minWidth = 260) {
  const total = layout.width + layout.gridWidth;
  if (!(total > 0)) return 0.5;
  const count = Math.max(1, Math.floor(gridColumns) || 1);
  const movement = Number.isFinite(delta) ? delta : 0;
  const desired = layout.width + (atStart ? movement : -movement);
  const minimum = Math.min(minWidth, layout.width);
  const maximum = Math.max(total - count * minWidth, layout.width);
  return Math.min(0.95, Math.max(0.05, Math.min(maximum, Math.max(minimum, desired)) / total));
}

export function limitSummaryParticipants(instances, activeIds, limit) {
  if (instances.length <= limit) return instances.slice();
  const active = new Set(activeIds.filter((id) => !!id));
  return instances.filter((instance) => active.has(instance.instanceId)).slice(0, limit);
}

function enumerateParticipants(instances) {
  const counts = new Map();
  return instances.map(({ appId }) => {
    const nth = counts.get(appId) ?? 0;
    counts.set(appId, nth + 1);
    return nth
      ? {
          appId,
          nth,
        }
      : {
          appId,
        };
  });
}
const participantKey = (participant) => `${participant.appId}\n${participant.nth ?? 0}`;

export function resolveSummaryParticipants(instances, participants) {
  const selected = new Set(participants.map(participantKey));
  const references = enumerateParticipants(instances);
  return instances.filter((instance, index) => selected.has(participantKey(references[index])));
}

export function serializeSummaryParticipants(instances, selected) {
  const references = enumerateParticipants(instances);
  return instances.flatMap((instance, index) =>
    selected.has(instance) ? [references[index]] : [],
  );
}
