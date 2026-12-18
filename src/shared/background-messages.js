// 仅接受本扩展页面发送的内部消息。无响应和后台错误分别抛出异常。
import { isHubMessage, HUB_MESSAGE_SOURCE } from "./protocol.js";

function isExtensionSender(sender) {
  return (
    sender.id === chrome.runtime.id &&
    typeof sender.url == `string` &&
    sender.url.startsWith(chrome.runtime.getURL(``))
  );
}

export function registerBackgroundHandlers(handlers) {
  const listener = (request, sender, respond) => {
    if (!isExtensionSender(sender) || !isHubMessage(request)) return;
    const action = request.action;
    if (typeof action != `string` || !Object.hasOwn(handlers, action)) return;
    const handler = handlers[action];
    Promise.resolve()
      .then(() => handler(request.data))
      .then(respond, (error) =>
        respond({
          __schError: error instanceof Error ? error.message : String(error),
        }),
      );
    return true;
  };
  chrome.runtime.onMessage.addListener(listener);
  return listener;
}

export async function requestBackground(action, data) {
  const response = await chrome.runtime.sendMessage({
    action,
    data,
    source: HUB_MESSAGE_SOURCE,
  });
  if (response?.__schError) throw Error(response.__schError);
  if (response == null) throw Error(`No background response: ${action}`);
  return response;
}
const CONFIG_CHANGED_EVENT = `configChanged`;

export function notifyConfigChanged() {
  return chrome.runtime
    .sendMessage({
      source: HUB_MESSAGE_SOURCE,
      event: CONFIG_CHANGED_EVENT,
    })
    .then(
      () => undefined,
      () => undefined,
    );
}

export function onConfigChanged(callback) {
  const listener = (message, sender) => {
    if (
      isExtensionSender(sender) &&
      isHubMessage(message) &&
      message.event === CONFIG_CHANGED_EVENT
    ) {
      callback();
    }
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
