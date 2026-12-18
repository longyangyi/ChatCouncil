// 公共接口，具体实现位于各功能模块。
export {
  FrameMessageError,
  bindFrameOrigin,
  ensureFrameOrigin,
  unbindFrameOrigin,
  getFrameOrigin,
  requestParent,
  connectToParent,
  notifyParent,
  requestFrame,
  registerFrameHandlers,
} from "./frame-messages.js";
export {
  FILE_TOKEN_ATTRIBUTE,
  APPLY_FILES_EVENT,
  APPLY_FILES_RESULT_EVENT,
  isSerializedFile,
  serializeFiles,
  deserializeFiles,
  applyFiles,
  findFileTarget,
} from "./file-transfer.js";
