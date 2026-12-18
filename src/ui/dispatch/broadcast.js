import { PlatformErrorType } from "../../shared/platform-state.js";
import { createBatchObserver, emptyObserver } from "./metrics.js";
import { createSerialQueue } from "../../shared/hub.js";

const DEFAULT_METRICS = {
  input_method: "button",
};
// 只有所有平台都在发送前因尚未就绪而阻塞时，才允许自动恢复草稿。
export function allTargetsBlocked(results) {
  return (
    results.length > 0 &&
    results.every(
      ({ result, removed }) =>
        !removed &&
        !result.ok &&
        result.status === "blocked" &&
        !result.attached &&
        result.error?.type === PlatformErrorType.NotReady &&
        (!result.error.delivery || result.error.delivery === "gate"),
    )
  );
}
export function createBroadcast({
  registry,
  tasks,
  serializeFiles,
  isTargetActive = () => true,
  isTargetUnready,
  subscribeTargets,
  observeSend = emptyObserver,
  onBatch,
}) {
  let prepareNewChat;
  function setNewChatPreparation(prepare) {
    prepareNewChat = prepare;
    return () => {
      prepareNewChat === prepare && (prepareNewChat = undefined);
    };
  }
  const enqueuePreparation = createSerialQueue();
  async function broadcastMessage(
    text,
    files,
    onDispatched,
    getTargets = registry.all,
    metrics = DEFAULT_METRICS,
    onResult,
  ) {
    const endTask = tasks.begin("send");
    let unsubscribe = () => {};
    const observations = [];
    try {
      const platforms = getTargets();
      const batch = createBatchObserver(observeSend, onBatch)(
        platforms,
        "manual",
        files.length > 0,
        metrics,
      );
      batch.start();
      const targets = platforms.map((platform, index) => {
        const observation = batch.observations[index];
        observations.push(observation);
        return {
          instanceId: platform.instanceId,
          appId: platform.appId,
          send: platform.send.bind(platform),
          observation,
        };
      });
      if (!targets.length) throw Error("No chat platforms are available");
      if (
        isTargetUnready &&
        targets.every(({ instanceId }) => isTargetActive(instanceId) && isTargetUnready(instanceId))
      )
        return targets.map(({ instanceId, appId, observation }) => {
          const blocked = {
            ok: false,
            status: "blocked",
            attached: false,
            error: {
              type: PlatformErrorType.NotReady,
              message: "Platform is not ready",
              delivery: "gate",
            },
          };
          observation.complete(blocked);
          const outcome = {
            instanceId,
            chatAppId: appId,
            result: blocked,
          };
          onResult?.(outcome);
          return outcome;
        });
      // 附件准备与目标关闭可能同时发生。若最后一个目标已关闭，立刻结束等待。
      const removedMarker = Symbol("all targets removed");
      const allRemoved = new Promise((resolve) => {
        const checkTargets = () => {
          targets.some((target) => isTargetActive(target.instanceId)) || resolve(removedMarker);
        };
        unsubscribe = subscribeTargets?.(checkTargets) ?? (() => {});
        checkTargets();
      });
      // 在队列中准备数据，保证连续发送时附件序列化顺序一致。平台间的实际发送仍然并行。
      const preparation = enqueuePreparation(async () =>
        targets.some((target) => isTargetActive(target.instanceId))
          ? Promise.race([
              (async () => ({
                text,
                files: files.length ? await serializeFiles(files) : [],
              }))(),
              allRemoved,
            ])
          : removedMarker,
      );
      const payload = await Promise.race([preparation, allRemoved]);
      const removedResult = (target) => {
        const outcome = {
          instanceId: target.instanceId,
          chatAppId: target.appId,
          removed: true,
          result: {
            ok: false,
            status: "blocked",
            attached: false,
            error: {
              type: PlatformErrorType.NotReady,
              message: "Platform was closed before sending",
            },
          },
        };
        target.observation.complete(outcome.result, "target_removed");
        onResult?.(outcome);
        return outcome;
      };
      return payload === removedMarker ||
        !targets.some((target) => isTargetActive(target.instanceId))
        ? targets.map(removedResult)
        : (onDispatched?.(),
          await Promise.all(
            targets.map(async (target) => {
              if (!isTargetActive(target.instanceId)) return removedResult(target);
              let result;
              target.observation.dispatched();
              try {
                result = await target.send(payload);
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
              target.observation.complete(result);
              const outcome = {
                instanceId: target.instanceId,
                chatAppId: target.appId,
                result,
              };
              onResult?.(outcome);
              return outcome;
            }),
          ));
    } catch (error) {
      for (let observation of observations)
        observation.complete(
          {
            ok: false,
            status: "error",
            attached: false,
          },
          "preparation_failed",
        );
      throw error;
    } finally {
      unsubscribe();
      endTask();
    }
  }
  async function newChatAll() {
    if (tasks.isBusy() || (prepareNewChat && !(await prepareNewChat()))) return;
    const endTask = tasks.begin("newChat");
    try {
      const targets = registry.all();
      return await Promise.all(targets.map((target) => target.newChat().catch(() => {})));
    } finally {
      endTask();
    }
  }
  return {
    broadcastMessage,
    newChatAll,
    setNewChatPreparation,
  };
}
