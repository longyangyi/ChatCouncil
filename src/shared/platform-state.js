// 平台错误类型及可用于截图和定位的元素尺寸。
export const PlatformErrorType = {
  LoadFailed: `loadFailed`,
  Timeout: `timeout`,
  SendFailed: `sendFailed`,
  AttachFailed: `attachFailed`,
  NotReady: `notReady`,
  Unknown: `unknown`,
};

export function measureElement(element) {
  const bounds = element.getBoundingClientRect();
  return {
    x: bounds.left,
    y: bounds.top,
    pageX: bounds.left + window.scrollX,
    pageY: bounds.top + window.scrollY,
    width: bounds.width,
    height: bounds.height,
    scrollHeight: element.scrollHeight,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    clientWidth: element.clientWidth,
  };
}
