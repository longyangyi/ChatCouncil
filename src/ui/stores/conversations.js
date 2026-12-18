import { STORAGE_KEYS } from "../../shared/core.js";

export const ConversationConflictError = class extends Error {
  constructor() {
    super("Saved conversation changed in another window");
    this.name = "ConversationConflictError";
  }
};
export function createConversationStore({ storage, commands }) {
  let records = [];
  let loading;
  let unwatch;
  let revision = -1;
  let lastError;
  const listeners = new Set();
  const applySnapshot = (snapshot) => {
    snapshot.revision < revision ||
      ((revision = snapshot.revision),
      (records = snapshot.records),
      listeners.forEach((listener) => listener()));
  };
  const store = {
    getState: () => records,
    getRevision: () => revision,
    getError: () => lastError,
    setError(error) {
      lastError = error;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    load() {
      loading ??= (async () => {
        unwatch ||= storage.watch(STORAGE_KEYS.savedConversations, (snapshot) => {
          snapshot || (revision = -1);
          applySnapshot(
            snapshot ?? {
              records: [],
              revision: 0,
            },
          );
        });
        applySnapshot(await commands.request("getConversations", {}));
        lastError === "load" && store.setError(undefined);
      })().catch((error) => {
        throw ((loading = undefined), error);
      });
      return loading;
    },
    async mutate(change) {
      const result = await commands.request("mutateConversation", change);
      if ((applySnapshot(result), !result.applied)) throw new ConversationConflictError();
      return result.records.find((record) => record.id === change.id);
    },
    async update(conversation, groups = conversation.groups, summary) {
      try {
        const updated = await store.mutate({
          type: "update",
          id: conversation.id,
          expectedRevision: conversation.revision,
          groups,
          ...(summary
            ? {
                summary,
              }
            : {}),
        });
        store.setError(undefined);
        return updated;
      } catch (error) {
        throw (store.setError(conversation.id), error);
      }
    },
    dispose() {
      unwatch?.();
      unwatch = undefined;
      loading = undefined;
      listeners.clear();
    },
  };
  return store;
}
