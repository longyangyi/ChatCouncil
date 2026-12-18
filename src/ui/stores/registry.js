export function createChatRegistry() {
  const pages = new Map();
  const registrationTimes = new Map();
  const listeners = new Set();
  const removalListeners = new Set();
  let isHidden = () => false;
  return {
    register(page) {
      pages.set(page.instanceId, page);
      registrationTimes.set(page.instanceId, Date.now());
      listeners.forEach((listener) => listener());
      return () => {
        pages.get(page.instanceId) === page &&
          (pages.delete(page.instanceId),
          registrationTimes.delete(page.instanceId),
          listeners.forEach((listener) => listener()));
      };
    },
    get: (instanceId) => pages.get(instanceId),
    registeredAt: (instanceId) => registrationTimes.get(instanceId),
    all: () =>
      [...pages.values()].filter(
        (page) => !removalListeners.has(page.instanceId) && !isHidden(page.instanceId),
      ),
    setHidden(predicate) {
      isHidden = predicate;
    },
    detach(instanceId) {
      removalListeners.add(instanceId);
      return () => void removalListeners.delete(instanceId);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
