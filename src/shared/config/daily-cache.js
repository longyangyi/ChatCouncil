// 每日刷新一次。失败也保留上次尝试时间，并发请求共享相同的 Promise。
const REFRESH_INTERVAL_MS = 86400000;

export function createDailyCache({
  storage,
  storageKey,
  validate,
  invalidMessage,
  fetchValue,
  onChanged,
  onError,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let info = null;
  let lastAttemptAt;
  let loaded = false;
  let pending;
  let timer;
  let started = false;
  let disposed = false;

  function reportError(error) {
    try {
      onError?.(error);
    } catch {}
  }

  async function loadCached() {
    if (!loaded) {
      loaded = true;
      try {
        const value = await storage.get(storageKey);
        if (!value || typeof value != `object` || Array.isArray(value)) return;
        const cached = value;
        if (
          (cached.info !== null && !validate(cached.info)) ||
          typeof cached.lastAttemptAt != `number` ||
          !Number.isFinite(cached.lastAttemptAt) ||
          cached.lastAttemptAt < 0
        )
          return;
        info = cached.info ?? null;
        lastAttemptAt = cached.lastAttemptAt;
      } catch (error) {
        reportError(error);
      }
    }
  }

  function remaining() {
    if (lastAttemptAt === undefined) return 0;
    const elapsed = now() - lastAttemptAt;
    return elapsed >= 0 && elapsed < REFRESH_INTERVAL_MS ? REFRESH_INTERVAL_MS - elapsed : 0;
  }

  async function save() {
    try {
      await storage.set(storageKey, {
        info,
        lastAttemptAt,
      });
    } catch (error) {
      reportError(error);
    }
  }

  function schedule() {
    if (timer !== undefined) {
      clearTimer(timer);
    }
    timer = undefined;
    if (started && !disposed) {
      timer = setTimer(() => {
        timer = undefined;
        get();
      }, remaining());
      timer.unref?.();
    }
  }

  // 先持久化尝试时间，再发起请求。失败时不清空之前的有效数据。

  async function refresh() {
    await loadCached();
    if (disposed || remaining() > 0) return info;
    lastAttemptAt = now();
    await save();
    if (disposed) return info;
    try {
      const value = await fetchValue();
      if (disposed) return info;
      if (!validate(value)) throw Error(invalidMessage);
      info = value;
      await save();
      if (!disposed) onChanged?.({ ...info });
    } catch (error) {
      reportError(error);
    }
    return info;
  }

  function get() {
    if (disposed) return Promise.resolve(info);
    if (!pending) {
      pending = refresh().finally(() => {
        pending = undefined;
        schedule();
      });
    }
    return pending;
  }

  return {
    get,
    peek: () => (info ? { ...info } : null),
    start() {
      if (!started && !disposed) {
        started = true;
        get();
      }
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) {
        clearTimer(timer);
      }
      timer = undefined;
    },
  };
}
