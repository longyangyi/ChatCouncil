// 自动模式按工作区的四个阶段设置等待时间，单位为秒。
export const DEFAULT_TIMES = Object.freeze({
  initial: 300,
  review: 300,
  rank: 300,
  final: 300,
});
export const MAX_SECONDS = 3600;
export function normalizeTimes(input = {}) {
  return Object.fromEntries(
    Object.entries(DEFAULT_TIMES).map(([key, fallback]) => {
      const value = Number(input?.[key]);
      return [key, Number.isInteger(value) && value >= 1 && value <= MAX_SECONDS ? value : fallback];
    }),
  );
}
