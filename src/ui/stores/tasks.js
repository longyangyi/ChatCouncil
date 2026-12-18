export function createHubTasks() {
  const tasks = new Map();
  const listeners = new Set();
  const notify = () => listeners.forEach((listener) => listener());
  const isBusy = () => tasks.size > 0;
  const isLayoutBusy = () =>
    [...tasks.values()].some((type) => type === "capture" || type === "newChat");
  return {
    begin(type = "send") {
      const token = Symbol(type);
      tasks.set(token, type);
      notify();
      return () => {
        tasks.delete(token) && notify();
      };
    },
    isBusy,
    subscribe: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    isLayoutBusy,
    waitForIdle() {
      return waitUntilIdle(isBusy);
    },
    waitForLayoutIdle() {
      return waitUntilIdle(isLayoutBusy);
    },
  };
  function waitUntilIdle(checkBusy) {
    return checkBusy()
      ? new Promise((resolve) => {
          const check = () => {
            checkBusy() || (listeners.delete(check), resolve());
          };
          listeners.add(check);
          check();
        })
      : Promise.resolve();
  }
}
