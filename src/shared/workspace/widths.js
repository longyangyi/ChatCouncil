// 按权重分配列宽并满足最小宽度。拖动分隔线只改变相邻两列。
const normalizeWeight = (weight) => (Number.isFinite(weight) && weight > 0 ? weight : 1);
const normalizeMinWidth = (minWidth) =>
  Number.isFinite(minWidth) && minWidth >= 0 ? minWidth : 260;

function fitWidths(widths, available, minimum = 0) {
  const fitted = widths.map((width) =>
    Number.isFinite(width) ? Math.min(available, Math.max(minimum, width)) : minimum,
  );
  if (!fitted.length) return fitted;
  let largest = 0;
  for (let index = 1; index < fitted.length; index++) {
    if (fitted[index] > fitted[largest]) {
      largest = index;
    }
  }
  let sum = fitted.reduce((total, width) => total + width, 0);
  if (Number.isFinite(sum)) {
    fitted[largest] = Math.min(available, Math.max(minimum, fitted[largest] + (available - sum)));
  }
  for (
    let attempt = 0;
    attempt < 3 &&
    ((sum = fitted.reduce((total, width) => total + width, 0)),
    !(Number.isFinite(sum) && sum <= available));
    attempt++
  ) {
    const correction = Number.isFinite(sum)
      ? Math.max(sum - available, fitted[largest] * 2 ** -52)
      : available * 2 ** -52 * fitted.length;
    fitted[largest] = Math.max(minimum, fitted[largest] - correction);
  }
  return fitted;
}

export function calculateColumnWidths(weights, available, minWidth = 260) {
  const count = weights.length;
  if (!count)
    return {
      widths: [],
      lambda: 0,
      resizable: false,
    };
  const total = Number.isFinite(available) && available > 0 ? available : 0;
  const minimum = normalizeMinWidth(minWidth);
  const equalWidths = () => ({
    widths: fitWidths(Array(count).fill(total / count), total),
    lambda: 0,
    resizable: false,
  });
  if (total <= count * minimum) return equalWidths();
  const validWeights = weights.map(normalizeWeight);
  let maximum = 0;
  for (let weight of validWeights) maximum = Math.max(maximum, weight);
  const ratios = validWeights.map((weight) => weight / maximum);
  const fixed = new Set();
  let scale = 0;
  for (; fixed.size < count;) {
    let sum = 0;
    for (let index = 0; index < count; index++) {
      if (!fixed.has(index)) {
        sum += ratios[index];
      }
    }
    scale = (total - fixed.size * minimum) / sum;
    let changed = false;
    for (let index = 0; index < count; index++) {
      if (!fixed.has(index) && scale * ratios[index] < minimum) {
        fixed.add(index);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const lambda = scale / maximum;
  return !Number.isFinite(lambda) || lambda <= 0
    ? equalWidths()
    : {
        widths: fitWidths(
          ratios.map((ratio) => Math.max(minimum, scale * ratio)),
          total,
          minimum,
        ),
        lambda,
        resizable: count > 1,
      };
}

export function resizeColumns(weights, layout, index, delta, minWidth = 260) {
  const nextWeights = weights.map(normalizeWeight);
  const rawWidths = layout.widths.map((width) => (Number.isFinite(width) && width > 0 ? width : 0));
  const total = rawWidths.reduce((sum, width) => sum + width, 0);
  const widths = Number.isFinite(total) ? rawWidths : fitWidths(rawWidths, Number.MAX_VALUE);
  const unchanged = () => ({
    weights: nextWeights,
    widths,
  });
  if (
    !layout.resizable ||
    !Number.isFinite(layout.lambda) ||
    layout.lambda <= 0 ||
    weights.length !== widths.length ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= weights.length - 1 ||
    !Number.isFinite(delta) ||
    delta === 0
  )
    return unchanged();
  const minimum = normalizeMinWidth(minWidth);
  const combined = widths[index] + widths[index + 1];
  if (!Number.isFinite(combined) || combined <= minimum * 2) return unchanged();
  let left = Math.min(combined - minimum, Math.max(minimum, widths[index] + delta));
  let right = combined - left;
  if (left === widths[index] && right === widths[index + 1]) return unchanged();
  const nextWidths = widths.slice();
  nextWidths[index] = left;
  nextWidths[index + 1] = right;
  for (let attempt = 0; attempt < 3; attempt++) {
    const sum = nextWidths.reduce((acc, width) => acc + width, 0);
    if (Number.isFinite(sum) && sum <= total) break;
    const adjust = left >= right ? index : index + 1;
    const correction = Number.isFinite(sum)
      ? Math.max(sum - total, nextWidths[adjust] * 2 ** -52)
      : total * 2 ** -52 * nextWidths.length;
    nextWidths[adjust] = Math.max(minimum, nextWidths[adjust] - correction);
    left = nextWidths[index];
    right = nextWidths[index + 1];
  }
  if (nextWidths.reduce((sum, width) => sum + width, 0) > total) return unchanged();
  const leftWeight = left / layout.lambda;
  const rightWeight = right / layout.lambda;
  if (
    !Number.isFinite(leftWeight) ||
    !Number.isFinite(rightWeight) ||
    leftWeight <= 0 ||
    rightWeight <= 0
  ) {
    return unchanged();
  }
  nextWeights[index] = leftWeight;
  nextWeights[index + 1] = rightWeight;
  return {
    weights: nextWeights,
    widths: nextWidths,
  };
}
