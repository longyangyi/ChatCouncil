import { allTargetsBlocked } from "../dispatch/broadcast.js";
import { createAttachments, revokeAttachment } from "./Attachments.jsx";
import { hubTasks } from "../runtime/hub.js";
import * as React from "react";

// 按空间隔离草稿和附件。每次修改都更新版本号，使旧的异步操作可以识别过期内容。
function createDraftStore(initialScope, options, initialText = "") {
  const { attachmentLimit, tasks } = options;
  const makeAttachments = (files, limit) => options.createAttachments(files, limit);
  const releaseAttachment = (attachment) => options.revokeAttachment(attachment);
  const draftsByScope = new Map();
  const listeners = new Set();
  let revision = 0;
  let disposed = false;
  const notify = () => listeners.forEach((listener) => listener());
  const createDraft = (text = "") => ({
    text,
    attachments: [],
    revision: ++revision,
    preparing: false,
  });
  draftsByScope.set(initialScope, createDraft(initialText));
  const getDraft = (scope) => {
    let draft = draftsByScope.get(scope);
    draft || ((draft = createDraft()), draftsByScope.set(scope, draft));
    return draft;
  };
  const saveDraft = (scope, draft) => {
    disposed || (draftsByScope.set(scope, draft), notify());
  };
  const patchDraft = (scope, patch) =>
    saveDraft(scope, {
      ...getDraft(scope),
      ...patch,
      revision: ++revision,
    });
  const deleteDraft = (scope) => {
    draftsByScope.get(scope)?.attachments.forEach(releaseAttachment);
    draftsByScope.delete(scope) && notify();
  };
  return {
    getDraft,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hasDraft(scope) {
      const draft = draftsByScope.get(scope);
      return !!draft && (!!draft.text || draft.attachments.length > 0);
    },
    setText(scope, update) {
      const draft = getDraft(scope);
      if (!draft.preparing)
        return (
          patchDraft(scope, {
            text: typeof update == "function" ? update(draft.text) : update,
          }),
          getDraft(scope).revision
        );
    },
    clearAttachments(scope) {
      const draft = getDraft(scope);
      draft.preparing ||
        (draft.attachments.forEach(releaseAttachment),
        patchDraft(scope, {
          attachments: [],
        }));
    },
    addFiles(scope, files) {
      const draft = getDraft(scope);
      if (draft.preparing) return false;
      const available = attachmentLimit - draft.attachments.length;
      available > 0 &&
        patchDraft(scope, {
          attachments: [...draft.attachments, ...makeAttachments(files, available)],
        });
      return files.length > available;
    },
    removeAttachment(scope, attachmentId) {
      const draft = getDraft(scope);
      if (draft.preparing) return;
      const attachment = draft.attachments.find((item) => item.id === attachmentId);
      attachment &&
        (releaseAttachment(attachment),
        patchDraft(scope, {
          attachments: draft.attachments.filter((item) => item.id !== attachmentId),
        }));
    },
    deleteDraft,
    retain(scopes) {
      const keep = new Set(scopes);
      for (let scope of [...draftsByScope.keys()]) keep.has(scope) || deleteDraft(scope);
    },
    async sendDraft(scope, dispatch) {
      const original = getDraft(scope);
      if (original.preparing || (!original.text && !original.attachments.length)) return;
      const endTask = tasks.begin("send");
      const preparingDraft = {
        ...original,
        preparing: true,
      };
      let clearedDraft;
      saveDraft(scope, preparingDraft);
      try {
        const files = original.attachments.map((attachment) => attachment.file);
        const results = await dispatch(original.text, files, () => {
          disposed ||
            draftsByScope.get(scope) !== preparingDraft ||
            (original.attachments.forEach(releaseAttachment),
            (clearedDraft = createDraft()),
            saveDraft(scope, clearedDraft));
        });
        // 只有所有目标都未能发送且用户尚未编辑新草稿时，才恢复原始内容及预览链接。
        clearedDraft &&
          draftsByScope.get(scope) === clearedDraft &&
          allTargetsBlocked(results) &&
          saveDraft(scope, {
            ...createDraft(original.text),
            attachments: makeAttachments(files, attachmentLimit),
          });
        return results;
      } finally {
        !disposed &&
          draftsByScope.get(scope) === preparingDraft &&
          saveDraft(scope, {
            ...original,
            preparing: false,
          });
        endTask();
      }
    },
    dispose() {
      disposed = true;
      for (let draft of draftsByScope.values()) draft.attachments.forEach(releaseAttachment);
      draftsByScope.clear();
      listeners.clear();
    },
  };
}
function createDraftRegistry() {
  const stores = new Set();
  return {
    hasDraft: (scope) => [...stores].some((store) => store.hasDraft(scope)),
    readText: (scope) => [...stores][0]?.getDraft(scope).text ?? "",
    writeText(scope, text) {
      for (let store of stores) store.setText(scope, text);
    },
    register(store) {
      stores.add(store);
      return () => void stores.delete(store);
    },
  };
}
const drafts = createDraftRegistry();
export const hasDraft = drafts.hasDraft;
export const readDraft = drafts.readText;
export const writeDraft = drafts.writeText;
const registerDraft = drafts.register;
function createComposerStore(scope, initialText = "") {
  return createDraftStore(
    scope,
    {
      attachmentLimit: 10,
      createAttachments,
      revokeAttachment,
      tasks: hubTasks,
    },
    initialText,
  );
}
export function useComposer(initialText = "", scope = "default", scopes) {
  const storeRef = React.useRef();
  storeRef.current ||= createComposerStore(scope, initialText);
  const store = storeRef.current;
  const mounted = React.useRef(false);
  const draft = React.useSyncExternalStore(store.subscribe, () => store.getDraft(scope));
  React.useEffect(() => {
    mounted.current = true;
    const unregister = registerDraft(store);
    const onPageHide = (event) => {
      event.persisted || store.dispose();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mounted.current = false;
      unregister();
      window.removeEventListener("pagehide", onPageHide);
      // 延迟到微任务再销毁，允许 React 在同一轮中重新挂载订阅。
      queueMicrotask(() => {
        mounted.current || store.dispose();
      });
    };
  }, [store]);
  React.useEffect(() => {
    scopes && store.retain(scopes);
  }, [store, scopes]);
  return {
    inputValue: draft.text,
    inputRevision: draft.revision,
    attachments: draft.attachments,
    preparing: draft.preparing,
    setInputValue: (update) => store.setText(scope, update),
    addFiles: (files) => store.addFiles(scope, files),
    removeAttachment: (attachmentId) => store.removeAttachment(scope, attachmentId),
    clearAttachments: () => store.clearAttachments(scope),
    sendDraft: (dispatch) => store.sendDraft(scope, dispatch),
  };
}
