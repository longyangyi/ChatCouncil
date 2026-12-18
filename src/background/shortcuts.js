import { isHubMessage, HUB_MESSAGE_SOURCE as MESSAGE_SOURCE } from "../shared/protocol.js";
import { SHORTCUT_TRIGGERED_EVENT as SHORTCUT_EVENT, isShortcutPayload } from "../shared/core.js";

// 快捷键来自子框架，只转发通过来源、标签页、框架和消息结构检查的请求。

function registerShortcutRelay() {
  const relay = (message, sender, respond) => {
    if (
      !isHubMessage(message) ||
      message.action !== "contentShortcut" ||
      sender.id !== chrome.runtime.id ||
      !Number.isSafeInteger(sender.tab?.id) ||
      sender.tab.id < 0 ||
      !Number.isSafeInteger(sender.frameId) ||
      sender.frameId <= 0
    )
      return;
    const payload = message.data;
    if (isShortcutPayload(payload)) {
      chrome.runtime
        .sendMessage({
          source: MESSAGE_SOURCE,
          event: SHORTCUT_EVENT,
          tabId: sender.tab.id,
          instanceId: payload.instanceId,
          action: payload.action,
          ...(payload.matchObj
            ? {
                matchObj: payload.matchObj,
              }
            : {}),
        })
        .then(
          () =>
            respond({
              success: true,
            }),
          (error) =>
            respond({
              __schError: error instanceof Error ? error.message : String(error),
            }),
        );
      return true;
    }
  };
  chrome.runtime.onMessage.addListener(relay);
  return relay;
}

export { registerShortcutRelay };
