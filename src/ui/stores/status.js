export function createChatStatus(now = Date.now) {
  const defaultStatus = {
    ready: false,
    error: null,
  };
  const states = new Map();
  const traces = new Map();
  const readySince = new Map();
  const everReady = new Set();
  let navigation = 0;
  const listeners = new Set();
  const publish = () => listeners.forEach((listener) => listener());
  const store = {
    get: (instanceId) => states.get(instanceId) ?? defaultStatus,
    isUnready(instanceId) {
      const status = states.get(instanceId);
      return !!status && (!status.ready || !!status.waiting);
    },
    set(instanceId, patch) {
      patch.ready && everReady.add(instanceId);
      const next = {
        ...store.get(instanceId),
        ...patch,
      };
      !next.ready || next.error || next.waiting
        ? readySince.delete(instanceId)
        : readySince.has(instanceId) || readySince.set(instanceId, now());
      states.set(instanceId, next);
      publish();
    },
    delete(instanceId) {
      readySince.delete(instanceId);
      everReady.delete(instanceId);
      const removed = states.delete(instanceId);
      (traces.delete(instanceId) || removed) && publish();
    },
    readySince: (instanceId) => readySince.get(instanceId),
    wasReady: (instanceId) => everReady.has(instanceId),
    trace: (instanceId) => traces.get(instanceId),
    traced: () => [...traces.keys()],
    startTrace(instanceId) {
      readySince.delete(instanceId);
      const previous = traces.get(instanceId);
      states.set(instanceId, {
        ready: false,
        waiting: false,
        error: null,
      });
      traces.set(instanceId, {
        navigation: ++navigation,
        startedAt: now(),
        site: "unknown",
        visible: previous?.visible ?? true,
      });
      publish();
    },
    updateTrace(instanceId, events) {
      const previous = traces.get(instanceId);
      if (!previous) return;
      const timestamp = now();
      const markTime = (flag, recorded) =>
        flag === undefined ? recorded : flag ? (recorded ?? timestamp) : undefined;
      const next = {
        ...previous,
        loadedAt: markTime(events.loaded, previous.loadedAt),
        agentAt: markTime(events.agent, previous.agentAt),
        failedAt: markTime(events.failed, previous.failedAt),
        interactedAt: markTime(events.interacted, previous.interactedAt),
        site: events.site ?? previous.site,
        visible: events.visible ?? previous.visible,
      };
      Object.keys(next).some((key) => next[key] !== previous[key]) &&
        (traces.set(instanceId, next), publish());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return store;
}
