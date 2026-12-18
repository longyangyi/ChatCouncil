// 管理单个聊天页面的生命周期。同一页面的发送请求排队执行，切换页面时让旧请求失效。

import { PlatformErrorType as ContentError } from "../shared/platform-state.js";
import { isAutomationUrl as configMatchesPage } from "../shared/core.js";
import { isReplyRequest } from "../shared/reply-validation.js";
import { throwIfAborted, withAbort, delay } from "./async.js";
import { runActions } from "./actions.js";
import { startCapture, scrollCapture, endCapture } from "./capture.js";
import { detectReplyProfile } from "./search-adapters.js";
import { isComposerReady, resolveComposer, waitForComposer } from "./composer.js";
import { diagnosePage } from "./diagnostics.js";
import { confirmPrepared, sendPrompt } from "./send-prompt.js";
import { draftText } from "./attach.js";
import { extractLatestReply } from "./reply.js";
import { readReviewStatus } from "./review-status.js";
import { detectGate } from "./page-gate.js";

const QUEUE_TIMEOUT_MS = 10000;
const CONFIG_TIMEOUT_MS = 30000;
const READY_POLL_MS = 100;
const GATE_POLL_MS = 1000;

function createPageAgent({ transport, platformFeatures, config: initialConfig }) {
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let config = initialConfig ?? null;
  let ready = false;
  let composer = null;
  let generation = 0;
  let waiting = false;
  let queue = Promise.resolve();
  let pageController;
  let readyTimer;
  let gateTimer;
  let gate = null;
  let capturing = false;
  let extraction;
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const notify = (action, data) => {
    if (!signal.aborted) {
      transport.notify(action, data);
    }
  };
  function isReady() {
    return (
      ready &&
      !!config &&
      configMatchesPage(config, location.href) &&
      isComposerReady(resolveComposer(config).element)
    );
  }
  function suspended() {
    return (
      capturing ||
      document.visibilityState === "hidden" ||
      window.innerWidth === 0 ||
      window.innerHeight === 0
    );
  }
  function refreshGate() {
    if (signal.aborted || !config || (suspended() && ready)) {
      return gate;
    }
    let nextGate = null;
    try {
      nextGate = detectGate(isReady());
    } catch {}
    if (nextGate !== gate) {
      gate = nextGate;
      notify("pageGate", {
        gate: nextGate,
      });
    }
    return nextGate;
  }
  async function loadConfig() {
    if (config) {
      return config;
    }
    const deadline = Date.now() + CONFIG_TIMEOUT_MS;
    let attempt = 0;
    let lastError;
    while (Date.now() < deadline) {
      throwIfAborted(signal);
      const remaining = deadline - Date.now();
      try {
        return await withAbort(
          transport.request("getConfig", undefined, Math.min(3000, remaining)),
          signal,
        );
      } catch (error) {
        throwIfAborted(signal);
        lastError = error;
      }
      await delay(Math.min(250 * 2 ** attempt++, 1500), signal);
    }
    throw lastError instanceof Error ? lastError : Error("Timed out waiting for AI评审团 configuration");
  }
  function enqueueSend(operation, requestSignal) {
    const expiresAt = Date.now() + QUEUE_TIMEOUT_MS;
    const run = () => {
      throwIfAborted(requestSignal);
      if (Date.now() > expiresAt) {
        throw Error("Send request expired while waiting for the previous send");
      }
      return operation();
    };
    const task = queue.then(run, run);
    queue = task.catch(() => undefined);
    return withAbort(task, requestSignal);
  }
  // 只用会话路由判定是否已切换对话，省略临时查询参数。
  const conversationKey = () => {
    const url = new URL(location.href);
    const id = ["conversation_id", "chat_id", "conversationId", "chatId"]
      .map((key) => url.searchParams.get(key))
      .find(Boolean);
    return (
      url.origin +
      url.pathname.replace(/\/$/, "") +
      (id ? "?id=" + id : "") +
      (url.hash.startsWith("#/") ? url.hash : "")
    );
  };
  const unlisten = transport.listen({
    confirmCouncilReply(request) {
      confirmPrepared(request?.filename);
    },
    getReviewStatus(request) {
      // 生成过程中编辑器可能暂时不可用，读取回答不依赖编辑器状态。
      if (signal.aborted || !config || !configMatchesPage(config, location.href)) {
        return { busy: false, error: "unavailable" };
      }
      const status = readReviewStatus(config.replyExtraction ?? detectReplyProfile());
      // 仅回传编辑器状态，绝不将用户的未发送草稿传给上层。
      if (typeof request?.prompt === "string" && request.prompt) {
        const editor = resolveComposer(config).element;
        if (editor) {
          const value = draftText(editor);
          status.composer = !value
            ? "empty"
            : value === request.prompt.trim()
              ? "pending"
              : "changed";
        }
      }
      return { ...status, conversation: conversationKey() };
    },
    extractLatestReply: async (request, options) => {
      if (extraction?.signal.aborted) {
        await extraction.task;
      }
      if (
        extraction ||
        !isReplyRequest(request) ||
        !config ||
        !configMatchesPage(config, location.href)
      ) {
        return {
          ok: false,
          error: "unavailable",
        };
      }
      const controller = new AbortController();
      const combinedSignal = AbortSignal.any(
        [signal, controller.signal, options?.signal].filter((item) => !!item),
      );
      const task = extractLatestReply(
        config.replyExtraction ?? detectReplyProfile(),
        combinedSignal,
      ).finally(() => {
        if (extraction?.task === task) {
          extraction = undefined;
        }
      });
      extraction = {
        requestId: request.requestId,
        controller,
        signal: combinedSignal,
        task,
      };
      return task;
    },
    cancelReplyExtraction: async (request) => {
      if (isReplyRequest(request) && extraction?.requestId === request.requestId) {
        extraction.controller.abort();
        await extraction.task;
      }
    },
    sendText: (request, options) => {
      throwIfAborted(signal);
      const controller = pageController;
      const version = generation;
      const combinedSignal = AbortSignal.any(
        [signal, controller?.signal, options?.signal].filter((item) => !!item),
      );
      throwIfAborted(combinedSignal);
      const run = async () =>
        request.requireAttachment &&
        request.conversation &&
        request.conversation !== conversationKey()
          ? {
              ok: false,
              status: "blocked",
              attached: false,
              error: {
                type: ContentError.NotReady,
                detail: "changedChat",
                message: "Conversation changed",
              },
            }
          : config &&
              ready &&
              controller &&
              pageController === controller &&
              generation === version &&
              configMatchesPage(config, location.href) &&
              isComposerReady(resolveComposer(config).element)
            ? sendPrompt(config, request, {
                ...platformFeatures,
                notify,
                signal: combinedSignal,
                deadline: options?.deadline,
              })
            : {
                ok: false,
                status: "blocked",
                attached: false,
                error: {
                  type: ContentError.NotReady,
                  message: "Platform is not ready; complete login or verification and send again",
                },
              };
      return !config ||
        !ready ||
        !configMatchesPage(config, location.href) ||
        !isComposerReady(resolveComposer(config).element)
        ? run()
        : enqueueSend(run, combinedSignal);
    },
    newChatPreprocess: async (request, options) => {
      const combinedSignal = AbortSignal.any([signal, options?.signal].filter((item) => !!item));
      throwIfAborted(combinedSignal);
      if (config && configMatchesPage(config, location.href)) {
        await runActions(config.newChatActions, "newChat", {
          context: {
            signal: combinedSignal,
          },
        });
      }
    },
    getLocationHref: () => {
      throwIfAborted(signal);
      return window.location.href;
    },
    getPageInfo: () => {
      throwIfAborted(signal);
      return {
        href: window.location.href,
        title: document.title,
        ready: isReady(),
        gate: refreshGate(),
      };
    },
    captureStart: async () => {
      throwIfAborted(signal);
      capturing = true;
      const dimensions = await startCapture(config);
      if (!dimensions) {
        capturing = false;
      }
      return dimensions;
    },
    triggerScroll: (position) => {
      throwIfAborted(signal);
      return scrollCapture(position);
    },
    captureEnd: () => {
      throwIfAborted(signal);
      try {
        endCapture();
      } finally {
        capturing = false;
        if (!signal.aborted) {
          refresh();
          refreshGate();
        }
      }
    },
    diagnose: () => {
      throwIfAborted(signal);
      return config ? diagnosePage(config) : null;
    },
  });
  function markWaiting() {
    const notifyWaiting = ready || !waiting;
    if (ready) {
      generation++;
    }
    ready = false;
    waiting = true;
    if (notifyWaiting) {
      notify("contentWaiting");
    }
  }
  async function initializePage(controller, runReadyActions = true) {
    try {
      if (runReadyActions) {
        await runActions(config.readyActions, "ready", {
          context: {
            signal: controller.signal,
          },
        });
      }
      throwIfAborted(controller.signal);
      if (!configMatchesPage(config, location.href)) {
        return refresh();
      }
      if (!isComposerReady(resolveComposer(config).element)) {
        markWaiting();
      }
      const input = await waitForComposer(config, {
        signal: controller.signal,
      });
      throwIfAborted(controller.signal);
      if (!configMatchesPage(config, location.href)) {
        return refresh();
      }
      if (pageController !== controller) {
        return;
      }
      ready = true;
      composer = input;
      waiting = false;
      notify("contentReady");
      resolveReady();
    } catch (error) {
      if (!controller.signal.aborted) {
        rejectReady(error);
      }
    }
  }
  function refresh() {
    if (!signal.aborted && config) {
      if (!configMatchesPage(config, location.href)) {
        markWaiting();
        pageController?.abort();
        pageController = undefined;
      } else if (ready && !isComposerReady(composer)) {
        if (suspended()) {
          return;
        }
        const replacement = resolveComposer(config).element;
        if (isComposerReady(replacement)) {
          composer = replacement;
        } else {
          markWaiting();
          if (pageController) {
            initializePage(pageController, false);
          }
        }
      } else {
        if (!pageController) {
          pageController = new AbortController();
          initializePage(pageController);
        }
      }
    }
  }
  (async () => {
    config = await loadConfig();
    throwIfAborted(signal);
    readyTimer = setInterval(refresh, READY_POLL_MS);
    refresh();
    gateTimer = setInterval(refreshGate, GATE_POLL_MS);
  })().catch((error) => rejectReady(error));
  readyPromise.catch(() => {});
  function dispose() {
    if (!signal.aborted) {
      lifecycle.abort();
      clearInterval(readyTimer);
      clearInterval(gateTimer);
      pageController?.abort();
      pageController = undefined;
      rejectReady(new DOMException("Page agent was disposed", "AbortError"));
      ready = false;
      capturing = false;
      unlisten();
      window.removeEventListener("pagehide", onPageHide);
      endCapture();
    }
  }
  const onPageHide = (event) => {
    if (!event.persisted) {
      dispose();
    }
  };
  window.addEventListener("pagehide", onPageHide);
  return {
    ready: readyPromise,
    dispose,
  };
}

export { createPageAgent };
