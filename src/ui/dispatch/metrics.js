import { PlatformErrorType } from "../../shared/platform-state.js";
import {
  getFrameState,
  getPanelWidthBucket,
  normalizeBatchResult,
  normalizePageLanguage,
  normalizeSendResult,
} from "../../shared/hub.js";

const ERROR_LABELS = {
  unbound: "frame_unbound",
  timeout: "frame_timeout",
  agent_error: "agent_error",
  page_changed: "page_changed",
};
export const emptyObserver = () => ({
  dispatched() {},
  complete() {},
});
export function createSendObserver({ status, readConfig, onResult, now = Date.now }) {
  let configInFlight;
  return (target, trigger, hasAttachments) => {
    if (!onResult) return emptyObserver(target, trigger, hasAttachments);
    const startedAt = now();
    const initialStatus = status.get(target.instanceId);
    const readySeen = status.wasReady(target.instanceId);
    const readiness =
      initialStatus.ready && !initialStatus.waiting
        ? "ready"
        : initialStatus.waiting
          ? "waiting"
          : initialStatus.error?.type === PlatformErrorType.LoadFailed
            ? "load_failed"
            : "loading";
    const frameState = getFrameState(initialStatus, status.trace(target.instanceId));
    let dispatched = false;
    let readyAtDispatch = false;
    let completed = false;
    // 同批次观察器共用正在读取的配置，读取结束后释放，下一批重新获取。
    const configPromise = (configInFlight ??= Promise.resolve()
      .then(readConfig)
      .catch(() => ({
        version: "unknown",
        builtinIds: [],
        customIds: [],
      })));
    configPromise.finally(() => {
      configInFlight === configPromise && (configInFlight = undefined);
    });
    return {
      dispatched() {
        dispatched = true;
        const current = status.get(target.instanceId);
        readyAtDispatch = current.ready && !current.waiting;
      },
      complete(result, override) {
        if (completed) return;
        completed = true;
        const durationMs = now() - startedAt;
        const errorCodes = {
          [PlatformErrorType.NotReady]: "not_ready",
          [PlatformErrorType.LoadFailed]: "load_failed",
          [PlatformErrorType.Timeout]: "timeout",
          [PlatformErrorType.SendFailed]: "send_failed",
          [PlatformErrorType.AttachFailed]: "attach_failed",
        };
        const errorCode =
          override ??
          (result.ok && result.status === "executed"
            ? "none"
            : (errorCodes[result.error?.type ?? ""] ?? "unknown"));
        const stage = result.error?.stage;
        const phase =
          override === "preparation_failed"
            ? "preparation"
            : errorCode === "not_ready" ||
                errorCode === "load_failed" ||
                (!dispatched && errorCode !== "preparation_failed")
              ? "readiness"
              : errorCode === "none"
                ? "completed"
                : ["input", "fill", "attach", "send"].includes(stage ?? "")
                  ? stage
                  : "transport";
        configPromise
          .then((config) => {
            const custom = config.customIds.includes(target.appId);
            const builtin = config.builtinIds.includes(target.appId);
            const page = dispatched ? result.report?.page : undefined;
            const delivery = result.error?.delivery;
            const failureDetail =
              result.ok && result.status === "executed"
                ? "none"
                : !dispatched || delivery === "gate"
                  ? "not_dispatched"
                  : override
                    ? "other"
                    : (result.error?.detail ??
                      (delivery && Object.hasOwn(ERROR_LABELS, delivery)
                        ? ERROR_LABELS[delivery]
                        : result.report
                          ? "other"
                          : result.status === "blocked" &&
                              result.error?.type === PlatformErrorType.NotReady
                            ? "agent_not_ready"
                            : "frame_unreachable"));
            return onResult(
              normalizeSendResult({
                schema_version: 3,
                platform_id: custom ? "custom" : builtin ? target.appId : "other",
                config_type: custom ? "custom" : builtin ? "builtin" : "unknown",
                config_version: config.version,
                trigger,
                outcome:
                  override === "canceled" || override === "target_removed"
                    ? "canceled"
                    : result.ok && result.status === "executed"
                      ? "executed"
                      : result.status === "blocked"
                        ? "blocked"
                        : "error",
                phase,
                error_code: errorCode,
                readiness,
                ready_seen: Number(readySeen),
                ready_at_dispatch: Number(readyAtDispatch),
                has_attachments: Number(hasAttachments),
                duration_ms: durationMs,
                execution_ms: result.report?.durationMs,
                execution_reported: Number(
                  typeof result.report?.durationMs == "number" &&
                    Number.isFinite(result.report.durationMs),
                ),
                page_lang: normalizePageLanguage(page?.lang),
                panel_width: getPanelWidthBucket(page?.width),
                failure_detail: failureDetail,
                frame_state: frameState,
              }),
            );
          })
          .catch(() => {});
      },
    };
  };
}
export function createBatchObserver(observeSend, onBatch) {
  return (targets, trigger, hasAttachments, metrics) => {
    const counts = {
      executed_count: 0,
      blocked_count: 0,
      error_count: 0,
      canceled_count: 0,
    };
    let completedCount = 0;
    let preparationFailed = false;
    let reported = false;
    let started = false;
    // 等待每个目标产生最终结果，整批只上报一次。
    const tryReport = () => {
      if (!started || reported || completedCount !== targets.length) return;
      reported = true;
      const outcome = targets.length
        ? preparationFailed
          ? "preparation_failed"
          : counts.canceled_count === targets.length
            ? "canceled"
            : counts.executed_count === targets.length
              ? "all_executed"
              : counts.executed_count
                ? "partial"
                : "none_executed"
        : "no_targets";
      const summary = normalizeBatchResult({
        trigger,
        batch_outcome: outcome,
        target_count: targets.length,
        ...counts,
        has_attachments: Number(hasAttachments),
        ...metrics,
        platform_count: new Set(targets.map((target) => target.appId)).size,
        is_first_send: 0,
      });
      summary &&
        onBatch &&
        Promise.resolve()
          .then(() => onBatch(summary))
          .catch(() => {});
    };
    return {
      observations: targets.map((target) => {
        const observer = observeSend(target, trigger, hasAttachments);
        let completed = false;
        return {
          dispatched: () => observer.dispatched(),
          complete(result, reason) {
            completed ||
              ((completed = true),
              observer.complete(result, reason),
              reason === "preparation_failed" && (preparationFailed = true),
              reason === "target_removed" || reason === "canceled"
                ? counts.canceled_count++
                : result.ok && result.status === "executed"
                  ? counts.executed_count++
                  : result.status === "blocked"
                    ? counts.blocked_count++
                    : counts.error_count++,
              completedCount++,
              tryReport());
          },
        };
      }),
      start: () => {
        started = true;
        tryReport();
      },
    };
  };
}
