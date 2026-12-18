import { HUB_MESSAGE_SOURCE } from "../../shared/protocol.js";
import { chatRegistry, chatStatus, useChatStatus, useLayout } from "../runtime/hub.js";
import { PlatformErrorType } from "../../shared/platform-state.js";
import { hasRequiredAttachments } from "../../shared/file-transfer.js";
import {
  FrameMessageError,
  bindFrameOrigin,
  ensureFrameOrigin,
  getFrameOrigin,
  registerFrameHandlers,
  requestFrame,
  unbindFrameOrigin,
} from "../../shared/frame-bridge.js";
import {
  isPlatformHome,
  resolveConversationUrl,
  resolveNavigationUrl,
  sanitizeConversationUrl,
  stripDeliveryDetails,
  tracker,
} from "../../shared/hub.js";
import {
  FILE_SEND_TIMEOUT_MS,
  PLATFORM_READY_TIMEOUT_MS,
  SEND_TIMEOUT_MS,
  isAutomationOrigin,
} from "../../shared/core.js";
import {
  confirmChatGLMExpiry,
  isLoginGate,
  isLoginOrigin,
  prepareSiteLogin,
  resolveLoginSite,
} from "../../shared/login.js";
import { Button, Flex, Typography } from "antd";
import { MAX_REPLY_LENGTH, REPLY_REQUEST_TIMEOUT_MS } from "../../shared/reply-validation.js";
import { useTranslation } from "react-i18next";
import { usePlatformName } from "./names.js";
import * as React from "react";
import { useLatest } from "../hooks/useLatest.js";
import { recordChatIntent } from "../runtime/chat-intent.js";
import { onTabActivated, watchLogin } from "../runtime/login-tracker.js";
import { PlatformLogo } from "./PlatformLogo.jsx";

async function extractLatestReply(request, signal) {
  const unavailable = {
    ok: false,
    error: "unavailable",
  };
  if (signal?.aborted) return unavailable;
  const payload = {
    requestId: crypto.randomUUID(),
  };
  const cancel = () => {
    try {
      request("cancelReplyExtraction", payload).catch(() => {});
    } catch {}
  };
  signal?.addEventListener("abort", cancel, {
    once: true,
  });
  try {
    const result = await request("extractLatestReply", payload);
    return signal?.aborted ? unavailable : result;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
const ERROR_TYPES = new Set(Object.values(PlatformErrorType));
const MAX_ERROR_REPORTS = 5;
const sendFailure = (type, error, delivery) => ({
  ok: false,
  status: "error",
  attached: false,
  error: {
    type,
    message: error instanceof Error ? error.message : String(error),
    ...(delivery
      ? {
          delivery,
        }
      : {}),
  },
});
const DELIVERY_ERRORS = {
  unbound: "unbound",
  timeout: "timeout",
  remote: "agent_error",
};
// 每个聊天实例拥有独立控制器。导航和刷新使用各自的序号，异步结果只作用于发起请求时的页面。
function createFrameController(
  instanceId,
  appId,
  iframeRef,
  latest,
  layout,
  controllerRef,
  setLoginBlocked,
) {
  let navigationId = 0;
  // 按实际发送请求区分触发通知。只接受本 iframe 目前在等的那一个请求。
  const councilDispatches = new Map();
  let reloadId = 0;
  let transientHomeUrl;
  let pendingUrl;
  const blockLogin = () => {
    const requestId = ++navigationId;
    const iframe = iframeRef.current;
    !pendingUrl &&
      iframe &&
      ((pendingUrl = iframe.src),
      requestFrame(iframe, "getLocationHref").then(
        (href) => {
          requestId === navigationId &&
            iframe === iframeRef.current &&
            (pendingUrl = resolveConversationUrl(getConfig(), href, pendingUrl));
        },
        () => {},
      ));
    chatStatus.set(instanceId, {
      ready: false,
      waiting: true,
      gate: "login",
      error: null,
    });
    setLoginBlocked(true);
  };
  const hasActivePage = () => !pendingUrl && !!iframeRef.current?.hasAttribute("src");
  // 页面允许的来源可能随平台配置变更。发请求前重新核对旧绑定。
  const requireFrame = () => {
    if (!iframeRef.current) throw new FrameMessageError("iframe not available", "unbound");
    const origin = getFrameOrigin(iframeRef.current);
    origin &&
      !isAutomationOrigin(latest.current.props.chatConfig, origin) &&
      unbindFrameOrigin(iframeRef.current);
    return iframeRef.current;
  };
  const getConfig = () => latest.current.props.chatConfig;
  const ensureOrigin = async () => {
    iframeRef.current &&
      (await ensureFrameOrigin(iframeRef.current, (origin) =>
        isAutomationOrigin(getConfig(), origin),
      ));
  };
  const navigate = (url) => {
    const requestId = ++navigationId;
    reloadId++;
    transientHomeUrl = undefined;
    pendingUrl = undefined;
    setLoginBlocked(false);
    chatStatus.startTrace(instanceId);
    const iframe = iframeRef.current;
    if (!iframe) return;
    unbindFrameOrigin(iframe);
    const site = resolveLoginSite(getConfig(), url);
    if (!site) {
      iframe.src = url;
      return;
    }
    const signal = controllerRef.current?.signal;
    pendingUrl = url;
    iframe.removeAttribute("src");
    prepareSiteLogin(site, {
      target: url,
      signal,
    }).then((prepared) => {
      signal?.aborted ||
        requestId !== navigationId ||
        iframe !== iframeRef.current ||
        (!prepared && site === "ChatGLM"
          ? blockLogin()
          : ((pendingUrl = undefined), (iframe.src = url)));
    });
  };
  const handle = {
    instanceId,
    appId,
    get url() {
      return getConfig().url;
    },
    reload() {
      const requestId = ++reloadId;
      const config = getConfig();
      handle.getPageInfo().then((info) => {
        if (
          requestId !== reloadId ||
          config !== getConfig() ||
          controllerRef.current?.signal.aborted
        )
          return;
        const state = layout.getState();
        const chat = state.groups
          .flatMap((group) => group.chats)
          .find((candidate) => candidate.instanceId === instanceId);
        const entry = chat
          ? state.conversation?.groups
              .flatMap((group) => group.entries)
              .find((candidate) => candidate.id === (chat.entryId ?? chat.instanceId))
          : undefined;
        // 重新加载时优先恢复会话地址，防止临时回退的首页覆盖已保存的会话链接。
        const url = resolveConversationUrl(
          config,
          info?.href,
          pendingUrl,
          entry?.url,
          latest.current.props.initialUrl,
        );
        const transient =
          info?.persist === false || (!!entry && url === config.url && url !== entry.url && !info);
        navigate(url);
        transient && isPlatformHome(url, config) && (transientHomeUrl = url);
      });
    },
    async newChat() {
      reloadId++;
      hasActivePage() &&
        (await requestFrame(iframeRef.current, "newChatPreprocess").catch(() => {}));
      navigate(getConfig().url);
    },
    async getHref() {
      const failed = chatStatus.get(instanceId).error?.type === PlatformErrorType.LoadFailed;
      const href =
        !hasActivePage() || failed
          ? undefined
          : await ensureOrigin()
              .then(() => requestFrame(iframeRef.current, "getLocationHref"))
              .catch(() => undefined);
      return resolveNavigationUrl(href, getConfig(), pendingUrl ?? latest.current.props.initialUrl);
    },
    async getPageInfo() {
      if (!hasActivePage()) return null;
      const requestId = navigationId;
      const config = getConfig();
      try {
        await ensureOrigin();
        const info = await requestFrame(requireFrame(), "getPageInfo");
        if (requestId !== navigationId || config !== getConfig()) return null;
        const href = sanitizeConversationUrl(info?.href, config);
        href && transientHomeUrl && !isPlatformHome(href, config) && (transientHomeUrl = undefined);
        return href && typeof info?.title == "string"
          ? {
              href,
              title: info.title.slice(0, 2048),
              ready: info.ready !== false,
              gate: isLoginGate(info.gate) ? info.gate : null,
              persist: !transientHomeUrl,
            }
          : null;
      } catch {
        return null;
      }
    },
    // 轮询不点击复制按钮。跨页面导航期间或来源不可验证时丢弃旧结果。
    onCouncilDispatching({ id } = {}) {
      councilDispatches.get(id)?.();
    },
    async getReviewStatus(prompt) {
      const unavailable = { busy: false, error: "unavailable" };
      if (!hasActivePage()) return unavailable;
      const config = getConfig();
      const requestId = navigationId;
      const signal = controllerRef.current?.signal;
      try {
        await ensureOrigin();
        const result = await requestFrame(
          requireFrame(),
          "getReviewStatus",
          prompt ? { prompt } : undefined,
          3000,
          signal,
        );
        if (signal?.aborted || requestId !== navigationId || config !== getConfig()) {
          return { busy: false, error: "changed" };
        }
        if (typeof result?.busy !== "boolean") return unavailable;
        const status = { busy: result.busy };
        if (["empty", "pending", "changed"].includes(result.composer))
          status.composer = result.composer;
        if (typeof result.conversation === "string") status.conversation = result.conversation;
        for (const field of ["userText", "reply"]) {
          const value = result[field];
          if (typeof value !== "string" || !value.trim()) continue;
          if (value.length > MAX_REPLY_LENGTH) status.error = "tooLarge";
          else status[field] = value;
        }
        if (typeof result.error === "string") status.error = result.error.slice(0, 80);
        return status;
      } catch {
        return unavailable;
      }
    },
    async confirmCouncilReply(filename) {
      if (!hasActivePage()) return;
      await ensureOrigin();
      await requestFrame(
        requireFrame(),
        "confirmCouncilReply",
        { filename },
        1500,
        controllerRef.current?.signal,
      );
    },
    async send(payload) {
      const requireAttachment = payload.requireAttachment === true;
      if (requireAttachment && !hasRequiredAttachments(payload.files)) {
        return sendFailure(
          PlatformErrorType.AttachFailed,
          "Missing or invalid required attachment",
        );
      }
      if (!chatStatus.get(instanceId).ready)
        return {
          ok: false,
          status: "blocked",
          attached: false,
          error: {
            type: PlatformErrorType.NotReady,
            message: "Complete login or verification and send again",
            delivery: "gate",
          },
        };
      const files = payload.files ?? [];
      const lifetime = controllerRef.current?.signal;
      const signal = payload.signal
        ? AbortSignal.any([payload.signal, lifetime].filter(Boolean))
        : lifetime;
      const navigation = chatStatus.trace(instanceId)?.navigation;
      let result;
      const dispatchId = requireAttachment && payload.onDispatch ? crypto.randomUUID() : undefined;
      if (dispatchId) councilDispatches.set(dispatchId, payload.onDispatch);
      try {
        await ensureOrigin();
        result = await requestFrame(
          requireFrame(),
          "sendText",
          {
            text: payload.text,
            files,
            ...(requireAttachment
              ? {
                  requireAttachment: true,
                  conversation: payload.conversation,
                  dispatchId,
                  ...(payload.retryOf
                    ? {
                        retryOf: {
                          filename: payload.retryOf.filename,
                          prompt: payload.retryOf.prompt,
                        },
                      }
                    : {}),
                }
              : {}),
            ...(payload.waitForSendButton === true
              ? {
                  waitForSendButton: true,
                }
              : {}),
          },
          files.length ? FILE_SEND_TIMEOUT_MS : SEND_TIMEOUT_MS,
          signal,
        );
        result
          ? (result = stripDeliveryDetails(result))
          : (tracker.error(Error("empty response"), "page", {
              chatAppId: appId,
              action: "sendText",
            }),
            (result = sendFailure(PlatformErrorType.SendFailed, "empty response", "agent_error")));
      } catch (error) {
        signal?.aborted ||
          tracker.error(error instanceof Error ? error : Error(String(error)), "page", {
            chatAppId: appId,
            action: "sendText",
          });
        const pageChanged =
          signal?.aborted || chatStatus.trace(instanceId)?.navigation !== navigation;
        result = sendFailure(
          PlatformErrorType.SendFailed,
          error,
          pageChanged
            ? "page_changed"
            : error instanceof FrameMessageError
              ? DELIVERY_ERRORS[error.kind]
              : undefined,
        );
      } finally {
        if (dispatchId) councilDispatches.delete(dispatchId);
      }
      !result.ok &&
        !signal?.aborted &&
        chatStatus.set(instanceId, {
          error: {
            type:
              result.error?.type === PlatformErrorType.NotReady
                ? PlatformErrorType.NotReady
                : result.error?.type === PlatformErrorType.AttachFailed
                  ? PlatformErrorType.AttachFailed
                  : PlatformErrorType.SendFailed,
            extra: result.error?.message ?? "Operation did not complete",
          },
        });
      return result;
    },
    async diagnose() {
      return requestFrame(requireFrame(), "diagnose", undefined, 10000);
    },
    extractLatestReply(signal) {
      const signals = [signal, controllerRef.current?.signal].filter((item) => !!item);
      return extractLatestReply(
        async (action, data) => (
          await ensureOrigin(),
          requestFrame(requireFrame(), action, data, REPLY_REQUEST_TIMEOUT_MS)
        ),
        AbortSignal.any(signals),
      );
    },
  };
  return {
    handle,
    navigate,
    blockLogin,
    hasActivePage,
  };
}
function usePlatformFrame(props) {
  const { chatConfig, instanceId } = props;
  const layout = useLayout();
  const status = useChatStatus(instanceId);
  const iframeRef = React.useRef(null);
  const controllerRef = React.useRef(undefined);
  const [initialUrl] = React.useState(props.initialUrl ?? chatConfig.url);
  const latest = useLatest({
    props,
  });
  const [needsLoginCheck] = React.useState(() => !!resolveLoginSite(chatConfig, initialUrl));
  const [loginBlocked, setLoginBlocked] = React.useState(false);
  const [{ handle, navigate, blockLogin, hasActivePage }] = React.useState(() =>
    createFrameController(
      instanceId,
      chatConfig.id,
      iframeRef,
      latest,
      layout,
      controllerRef,
      setLoginBlocked,
    ),
  );
  React.useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    needsLoginCheck ? navigate(initialUrl) : chatStatus.startTrace(instanceId);
    const unregister = chatRegistry.register(handle);
    return () => {
      controller.abort();
      iframeRef.current && unbindFrameOrigin(iframeRef.current);
      unregister();
      chatStatus.delete(instanceId);
    };
  }, [handle, instanceId, navigate, initialUrl, needsLoginCheck]);
  React.useEffect(() => {
    if (resolveLoginSite(chatConfig, chatConfig.url) !== "ChatGLM") return;
    const onVisibilityChange = () => {
      const iframe = iframeRef.current;
      !document.hidden &&
        iframe?.hasAttribute("src") &&
        prepareSiteLogin("ChatGLM", {
          existingOnly: true,
        });
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [chatConfig]);
  const configKey = JSON.stringify(chatConfig);
  const previousConfigKey = React.useRef(configKey);
  React.useEffect(() => {
    previousConfigKey.current !== configKey &&
      ((previousConfigKey.current = configKey), handle.reload());
  }, [configKey, handle]);
  React.useEffect(() => {
    let errorReports = 0;
    const resetInterval = setInterval(() => (errorReports = 0), 60000);
    const isChatGLM = () =>
      !!iframeRef.current &&
      resolveLoginSite(latest.current.props.chatConfig, getFrameOrigin(iframeRef.current) ?? "") ===
        "ChatGLM";
    // 仅接受当前 iframe 发出的消息，且其来源必须在该平台允许的范围内。
    const unregister = registerFrameHandlers(
      {
        getConfig: () => latest.current.props.chatConfig,
        getInstanceId: () => instanceId,
        councilDispatching: handle.onCouncilDispatching,
        confirmChatGLMExpiry: (reason) => isChatGLM() && confirmChatGLMExpiry(reason),
        chatGLMSessionLost: () => {
          isChatGLM() && blockLogin();
        },
        contentReady: () => {
          chatStatus.set(instanceId, {
            ready: true,
            waiting: false,
            error: null,
          });
        },
        contentWaiting: () => {
          chatStatus.set(instanceId, {
            ready: false,
            waiting: true,
            error: null,
          });
        },
        pageGate: (payload) => {
          (payload?.gate === null || isLoginGate(payload?.gate)) &&
            chatStatus.set(instanceId, {
              gate: payload.gate,
            });
        },
        contentError: (error) => {
          ERROR_TYPES.has(error?.type) &&
            chatStatus.set(instanceId, {
              ...([
                PlatformErrorType.LoadFailed,
                PlatformErrorType.Timeout,
                PlatformErrorType.NotReady,
              ].includes(error.type)
                ? {
                    ready: false,
                    waiting: error.type === PlatformErrorType.NotReady,
                  }
                : {}),
              error: {
                type: error.type,
                extra: typeof error.extra == "string" ? error.extra : undefined,
              },
            });
        },
        logError: (report) => {
          ++errorReports > MAX_ERROR_REPORTS ||
            !report?.error ||
            tracker.error(Error("Platform operation failed"), "content script", {
              chatAppId: chatConfig.id,
            });
        },
        intentObserved: () => recordChatIntent(instanceId),
      },
      (source, event) =>
        !source ||
        !hasActivePage() ||
        source !== iframeRef.current?.contentWindow ||
        !isAutomationOrigin(latest.current.props.chatConfig, event.origin)
          ? false
          : (bindFrameOrigin(iframeRef.current, event.origin),
            chatStatus.updateTrace(instanceId, {
              agent: true,
              site: "platform",
            }),
            true),
    );
    const onLoginMessage = (event) => {
      const data = event.data;
      iframeRef.current?.hasAttribute("src") &&
        event.source === iframeRef.current.contentWindow &&
        isLoginOrigin(event.origin) &&
        data?.source === HUB_MESSAGE_SOURCE &&
        data.action === "loginPage" &&
        (chatStatus.updateTrace(instanceId, {
          site: "foreign",
        }),
        chatStatus.get(instanceId).gate ||
          chatStatus.set(instanceId, {
            gate: "login",
          }));
    };
    window.addEventListener("message", onLoginMessage);
    return () => {
      clearInterval(resetInterval);
      unregister();
      window.removeEventListener("message", onLoginMessage);
    };
  }, [instanceId, layout, blockLogin, hasActivePage]);
  React.useEffect(() => {
    if (status.ready || status.waiting || status.error) return;
    const timer = setTimeout(
      () =>
        chatStatus.set(instanceId, {
          ready: false,
          error: {
            type: PlatformErrorType.Timeout,
          },
        }),
      PLATFORM_READY_TIMEOUT_MS,
    );
    return () => clearTimeout(timer);
  }, [status.ready, status.waiting, status.error, instanceId]);
  const visible = props.visible !== false;
  React.useEffect(
    () =>
      chatStatus.updateTrace(instanceId, {
        visible,
      }),
    [instanceId, visible],
  );
  React.useEffect(() => {
    const onBlur = () =>
      setTimeout(() => {
        iframeRef.current &&
          document.activeElement === iframeRef.current &&
          chatStatus.updateTrace(instanceId, {
            interacted: true,
          });
      });
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [instanceId]);
  return {
    iframe: iframeRef,
    initialUrl: needsLoginCheck ? undefined : initialUrl,
    onError: () => {
      hasActivePage() &&
        (chatStatus.updateTrace(instanceId, {
          failed: true,
          site: "error",
        }),
        chatStatus.set(instanceId, {
          ready: false,
          waiting: false,
          error: {
            type: PlatformErrorType.LoadFailed,
          },
        }));
    },
    onLoad: () => {
      if (!hasActivePage()) return;
      chatStatus.trace(instanceId)?.loadedAt !== undefined && chatStatus.startTrace(instanceId);
      chatStatus.set(instanceId, {
        ready: false,
        waiting: false,
        error: null,
      });
      chatStatus.updateTrace(instanceId, {
        loaded: true,
        agent: false,
      });
      // 页面加载后异步确认内容脚本是否就绪，忽略已过期导航的响应。
      const navigation = chatStatus.trace(instanceId)?.navigation;
      iframeRef.current &&
        requestFrame(iframeRef.current, "getLocationHref").then(
          () => {
            chatStatus.trace(instanceId)?.navigation === navigation &&
              chatStatus.updateTrace(instanceId, {
                agent: true,
                site: "platform",
              });
          },
          () => {},
        );
      handle.getPageInfo().then((info) => {
        !controllerRef.current?.signal.aborted &&
          hasActivePage() &&
          (info?.ready
            ? chatStatus.set(instanceId, {
                ready: true,
                waiting: false,
                error: null,
              })
            : chatStatus.get(instanceId).ready ||
              chatStatus.set(instanceId, {
                ready: false,
                waiting: true,
              }),
          info &&
            chatStatus.set(instanceId, {
              gate: info.gate ?? null,
            }));
      });
    },
    loginBlocked,
    retry: handle.reload,
  };
}
const tabs = globalThis.chrome?.tabs;
tabs?.getCurrent &&
  tabs.onActivated &&
  tabs
    .getCurrent()
    .then((tab) => {
      tab?.id &&
        tabs.onActivated.addListener(({ tabId, windowId }) => {
          windowId === tab.windowId && onTabActivated(tabId === tab.id);
        });
    })
    .catch(() => {});
const FRAME_SANDBOX = [
  "allow-downloads",
  "allow-forms",
  "allow-modals",
  "allow-orientation-lock",
  "allow-pointer-lock",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-presentation",
  "allow-same-origin",
  "allow-scripts",
  "allow-storage-access-by-user-activation",
  "allow-top-navigation-to-custom-protocols",
].join(" ");
function LoginRequired({ chatConfig, instanceId, retry }) {
  const { t: translate } = useTranslation();
  const platformName = usePlatformName()(chatConfig.id).name;
  return (
    <Flex className="site-login" vertical={true} align="center" justify="center" gap="middle">
      <PlatformLogo appId={chatConfig.id} name={platformName} />
      <Typography.Text type="secondary" role="status">
        {translate("platform.loginCheckFailed", {
          platform: platformName,
        })}
      </Typography.Text>
      <Flex justify="center" gap="small" wrap={true}>
        <Button
          type="primary"
          href={chatConfig.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => watchLogin(instanceId)}
        >
          {translate("platform.signIn")}
        </Button>
        <Button onClick={retry}>{translate("toolbar.reload")}</Button>
      </Flex>
    </Flex>
  );
}
export const IframePlatformPage = (props) => {
  const { iframe, initialUrl, onError, onLoad, loginBlocked, retry } = usePlatformFrame(props);
  return (
    <div className="iframe-wrapper" onPointerDownCapture={() => recordChatIntent(props.instanceId)}>
      <iframe
        hidden={loginBlocked}
        src={initialUrl}
        ref={iframe}
        data-instance-id={props.instanceId}
        data-chat-app-id={props.chatConfig.id}
        sandbox={FRAME_SANDBOX}
        onError={onError}
        onLoad={onLoad}
        allow={
          "clipboard-write; clipboard-read; microphone; camera; geolocation; autoplay; fullscreen; picture-in-picture; storage-access; web-share"
        }
      />
      {loginBlocked && props.visible !== false && (
        <LoginRequired chatConfig={props.chatConfig} instanceId={props.instanceId} retry={retry} />
      )}
    </div>
  );
};
