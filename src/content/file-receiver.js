// 主世界接收附件，并通过与请求对应的临时标记定位输入目标。

import { ATTACH_METHODS } from "../shared/environment.js";
import { isHubMessage, HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import {
  deserializeFiles as restoreFiles,
  applyFiles as dispatchFiles,
  APPLY_FILES_RESULT_EVENT as FILES_RESULT,
  findFileTarget,
  FILE_TOKEN_ATTRIBUTE as FILE_TARGET_ATTR,
  isSerializedFile as isFilePayload,
} from "../shared/frame-bridge.js";

function installFileReceiver() {
  const onMessage = (event) => {
    if (event.source !== window || !isHubMessage(event.data)) {
      return;
    }
    const message = event.data;
    if (
      message.type !== "sch:applyFiles" ||
      typeof message.token != "string" ||
      !Array.isArray(message.files) ||
      !message.method ||
      !ATTACH_METHODS.includes(message.method)
    ) {
      return;
    }
    const files = message.files.filter(isFilePayload);
    const target = findFileTarget(message.token);
    let ok = false;
    if (
      target &&
      files.length > 0 &&
      typeof message.expiresAt == "number" &&
      Number.isFinite(message.expiresAt) &&
      Date.now() < message.expiresAt
    ) {
      try {
        ok = dispatchFiles(message.method, target, restoreFiles(files));
      } catch (error) {
        console.warn("[AI评审团] apply files failed", error);
      }
    }
    target?.removeAttribute(FILE_TARGET_ATTR);
    const result = {
      source: HUB_SOURCE,
      type: FILES_RESULT,
      token: message.token,
      ok,
    };
    window.postMessage(result, "*");
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

export { installFileReceiver };
