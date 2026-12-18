import { createBatchObserver, emptyObserver } from "./metrics.js";
import { EXTERNAL_SEND_METRICS } from "../../shared/hub.js";
import { PlatformErrorType } from "../../shared/platform-state.js";

// 外部调用可以早于平台初始化。按实例等待就绪，实例移除或等待超时后分别报告结果。
export function createDeferredDispatcher({
  registry,
  status,
  countPreloadTime = false,
  observeSend = emptyObserver,
  onBatch,
}) {
  return function (
    text,
    requestedTargets,
    callbacks = {},
    {
      timeoutMs = 60000,
      settleMs = 2000,
      isMounted = () => true,
      subscribeLayout,
      files = [],
    } = {},
  ) {
    const targets = [
      ...new Map(requestedTargets.map((target) => [target.instanceId, target])).values(),
    ];
    const pendingIds = new Set(targets.map((target) => target.instanceId));
    const batch = createBatchObserver(observeSend, onBatch)(
      targets,
      "external",
      false,
      EXTERNAL_SEND_METRICS,
    );
    const observations = new Map(
      targets.map((target, index) => [target.instanceId, batch.observations[index]]),
    );
    const results = new Map();
    const settling = new Map();
    let active = true;
    let scheduled = false;
    let started = false;
    const cancelSettle = (instanceId) => {
      const pending = settling.get(instanceId);
      pending && (clearTimeout(pending.timer), settling.delete(instanceId));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      for (let instanceId of settling.keys()) cancelSettle(instanceId);
      unsubscribeRegistry();
      unsubscribeStatus();
      unsubscribeLayout();
    };
    const finishIfComplete = () => {
      active &&
        results.size === targets.length &&
        ((active = false),
        cleanup(),
        callbacks.onComplete?.(targets.map((target) => results.get(target.instanceId))));
    };
    const recordResult = (target, result, reason) => {
      if (!active) return;
      observations.get(target.instanceId).complete(result, reason);
      const outcome = {
        instanceId: target.instanceId,
        chatAppId: target.appId,
        result,
      };
      results.set(target.instanceId, outcome);
      callbacks.onResult?.(outcome);
      finishIfComplete();
    };
    const failTarget = (target, type, message, reason) => {
      pendingIds.delete(target.instanceId);
      cancelSettle(target.instanceId);
      recordResult(
        target,
        {
          ok: false,
          status: "error",
          attached: false,
          error: {
            type,
            message,
          },
        },
        reason,
      );
    };
    const dispatchReady = () => {
      if (active) {
        started = true;
        batch.start();
        for (let target of targets) {
          if (!active) return;
          if (!pendingIds.has(target.instanceId)) continue;
          if (!isMounted(target.instanceId)) {
            failTarget(
              target,
              PlatformErrorType.SendFailed,
              "Platform left the layout before automatic send",
              "target_removed",
            );
            continue;
          }
          const state = status.get(target.instanceId);
          if (state.error) {
            cancelSettle(target.instanceId);
            state.error.type !== PlatformErrorType.Timeout &&
              failTarget(target, state.error.type, state.error.extra ?? state.error.type);
            continue;
          }
          const handle = registry.get(target.instanceId);
          if (!state.ready || !handle) {
            cancelSettle(target.instanceId);
            continue;
          }
          // 页面句柄改变意味着原来的稳定计时已经失效，需按新句柄重新计算。
          let pending = settling.get(target.instanceId);
          if (
            (pending &&
              pending.handle !== handle &&
              (cancelSettle(target.instanceId), (pending = undefined)),
            !pending || pending.settled)
          ) {
            if (!pending && settleMs > 0) {
              const readyAt = countPreloadTime ? status.readySince(target.instanceId) : undefined;
              const registeredAt = countPreloadTime
                ? registry.registeredAt(target.instanceId)
                : undefined;
              const elapsed =
                readyAt === undefined || registeredAt === undefined
                  ? 0
                  : Math.max(0, Date.now() - Math.max(readyAt, registeredAt));
              if (elapsed < settleMs) {
                const entry = {
                  handle,
                  timer: undefined,
                  settled: false,
                };
                settling.set(target.instanceId, entry);
                entry.timer = setTimeout(() => {
                  active &&
                    settling.get(target.instanceId) === entry &&
                    ((entry.timer = undefined), (entry.settled = true), dispatchReady());
                }, settleMs - elapsed);
                continue;
              }
            }
            // 先移出等待集合，再启动异步发送，避免状态回调触发重复发送。
            pendingIds.delete(target.instanceId);
            cancelSettle(target.instanceId);
            (async () => {
              let result;
              observations.get(target.instanceId).dispatched();
              try {
                result = await handle.send({
                  text,
                  files,
                  waitForSendButton: true,
                });
              } catch (error) {
                result = {
                  ok: false,
                  status: "error",
                  attached: false,
                  error: {
                    type: PlatformErrorType.SendFailed,
                    message: error instanceof Error ? error.message : String(error),
                  },
                };
              }
              recordResult(target, result);
            })();
          }
        }
        pendingIds.size || cleanup();
        finishIfComplete();
      }
    };
    const scheduleDispatch = () => {
      if (active) {
        for (let [instanceId, entry] of settling) {
          const state = status.get(instanceId);
          (!state.ready || state.error || registry.get(instanceId) !== entry.handle) &&
            cancelSettle(instanceId);
        }
        scheduled ||
          ((scheduled = true),
          queueMicrotask(() => {
            scheduled = false;
            dispatchReady();
          }));
      }
    };
    const unsubscribeRegistry = registry.subscribe(scheduleDispatch);
    const unsubscribeStatus = status.subscribe(scheduleDispatch);
    const unsubscribeLayout = subscribeLayout?.(scheduleDispatch) ?? (() => {});
    const timeout = setTimeout(() => {
      if (active) {
        for (let target of targets) {
          if (!pendingIds.has(target.instanceId)) continue;
          const mounted = isMounted(target.instanceId);
          failTarget(
            target,
            PlatformErrorType.Timeout,
            "Platform did not become ready before automatic send timed out",
          );
          mounted &&
            status.set(target.instanceId, {
              ready: false,
              error: {
                type: PlatformErrorType.Timeout,
              },
            });
        }
        cleanup();
      }
    }, timeoutMs);
    scheduleDispatch();
    return () => {
      if (started)
        for (let observation of observations.values())
          observation.complete(
            {
              ok: false,
              status: "error",
              attached: false,
            },
            "canceled",
          );
      active = false;
      pendingIds.clear();
      cleanup();
    };
  };
}
