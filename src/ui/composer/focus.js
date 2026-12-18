import * as React from "react";
import { hubEvents, useHubEvent } from "../runtime/events.js";
import { presentation } from "../runtime/hub.js";

const CHAT_FRAME_SELECTOR = "iframe[data-instance-id]";
export function useComposerFocus(inputRef, active, enabled, launchPending) {
  const initialFocusPending = React.useRef(true);
  const initialLaunchPending = React.useRef(launchPending).current;
  const canRestoreFocus = React.useRef(true);
  const pendingRestore = React.useRef();
  const [restoreToken, setRestoreToken] = React.useState();
  const pendingNavigation = React.useRef();
  const [navigationId, setNavigationId] = React.useState();
  // 用户在其他位置主动操作后，取消之前排队的自动聚焦，避免对话框抢回焦点。
  React.useLayoutEffect(() => {
    const cancelInitialFocus = () => {
      initialFocusPending.current = false;
    };
    const cancelPendingFocus = () => {
      cancelInitialFocus();
      canRestoreFocus.current = false;
      pendingRestore.current = undefined;
      pendingNavigation.current = undefined;
    };
    const onPointerDown = (event) => {
      event.isTrusted && cancelPendingFocus();
    };
    const onKeyDown = (event) => {
      event.isTrusted &&
        ((pendingNavigation.current = undefined),
        event.key === "Tab" ? cancelPendingFocus() : cancelInitialFocus());
    };
    const onFocusIn = (event) => {
      (initialLaunchPending &&
        event.target instanceof Element &&
        event.target.matches(CHAT_FRAME_SELECTOR)) ||
        cancelInitialFocus();
    };
    const onVisibilityChange = () => {
      document.hidden &&
        ((pendingRestore.current = undefined), (pendingNavigation.current = undefined));
    };
    const unsubscribe = hubEvents.on("chatIntentObserved", cancelPendingFocus);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      pendingRestore.current = undefined;
      pendingNavigation.current = undefined;
      unsubscribe();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [initialLaunchPending]);
  React.useLayoutEffect(() => {
    if (!initialFocusPending.current) return;
    if (!active) {
      initialFocusPending.current = false;
      return;
    }
    if (!enabled) return;
    const tryInitialFocus = () => {
      if (!initialFocusPending.current || !document.hasFocus() || document.hidden) return;
      const textarea = inputRef.current?.resizableTextArea?.textArea;
      const focusedElement = document.activeElement;
      focusedElement !== document.body &&
      focusedElement !== textarea &&
      !(initialLaunchPending && focusedElement?.matches(CHAT_FRAME_SELECTOR))
        ? (initialFocusPending.current = false)
        : textarea?.getClientRects().length &&
          !textarea.disabled &&
          ((initialFocusPending.current = false), textarea.focus());
    };
    window.addEventListener("focus", tryInitialFocus);
    document.addEventListener("visibilitychange", tryInitialFocus);
    tryInitialFocus();
    return () => {
      window.removeEventListener("focus", tryInitialFocus);
      document.removeEventListener("visibilitychange", tryInitialFocus);
    };
  }, [active, enabled, initialLaunchPending, inputRef]);
  React.useLayoutEffect(() => {
    if (
      !restoreToken ||
      pendingRestore.current !== restoreToken ||
      !enabled ||
      ((pendingRestore.current = undefined), !active || document.hidden || !document.hasFocus())
    )
      return;
    const focusedElement = document.activeElement;
    if (focusedElement !== document.body && !focusedElement?.matches(CHAT_FRAME_SELECTOR)) return;
    const textarea = inputRef.current?.resizableTextArea?.textArea;
    textarea?.getClientRects().length &&
      !textarea.disabled &&
      textarea.focus({
        preventScroll: true,
      });
  }, [restoreToken, active, enabled, inputRef]);
  // 导航开始时记下请求序号，结束时只处理最近一次请求。
  useHubEvent("composerNavigationFocus", (requestId, completed) => {
    if (completed) pendingNavigation.current === requestId && setNavigationId(requestId);
    else
      return (
        (pendingNavigation.current = requestId),
        presentation.composerNavigationFocus?.(requestId, false)
      );
  });
  React.useLayoutEffect(() => {
    if (!navigationId || pendingNavigation.current !== navigationId) return;
    if (!active) {
      pendingNavigation.current = undefined;
      return;
    }
    if (!enabled) return;
    const focusAfterNavigation = async () => {
      if (pendingNavigation.current !== navigationId) return;
      const textarea = inputRef.current?.resizableTextArea?.textArea;
      if (document.hidden || !textarea?.getClientRects().length || textarea.disabled) return;
      const windowFocused = presentation.composerNavigationFocus
        ? await presentation.composerNavigationFocus(navigationId, true).catch(() => false)
        : document.hasFocus();
      pendingNavigation.current === navigationId &&
        ((pendingNavigation.current = undefined),
        windowFocused &&
          !document.hidden &&
          textarea.getClientRects().length &&
          !textarea.disabled &&
          ((canRestoreFocus.current = true),
          textarea.focus({
            preventScroll: true,
          })));
    };
    const frameId = requestAnimationFrame(() => void focusAfterNavigation());
    return () => cancelAnimationFrame(frameId);
  }, [navigationId, enabled, active, inputRef]);
  useHubEvent("focusInput", () => {
    const textarea = inputRef.current?.resizableTextArea?.textArea;
    active &&
      enabled &&
      textarea?.getClientRects().length &&
      !textarea.disabled &&
      textarea.focus();
  });
  return () => {
    if (
      !canRestoreFocus.current ||
      document.activeElement !== inputRef.current?.resizableTextArea?.textArea
    )
      return;
    const token = Symbol();
    pendingRestore.current = token;
    return () => {
      pendingRestore.current === token && setRestoreToken(token);
    };
  };
}
