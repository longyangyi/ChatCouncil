// 串行执行布局变更，单次失败不会阻断后续操作。

export function normalizeLayoutRevision(revision) {
  return typeof revision == `number` && Number.isSafeInteger(revision) && revision >= 0
    ? revision
    : 0;
}

export function createSerialQueue() {
  let tail = Promise.resolve();
  return (task) => {
    const next = tail.then(task, task);
    tail = next.catch(() => undefined);
    return next;
  };
}
