// 页面、内容脚本与扩展后台共享的消息标识。接收方还需独立校验发送方及来源。
export const HUB_MESSAGE_SOURCE = "ai-council";

export function isHubMessage(message) {
  return !!message && typeof message == `object` && message.source === HUB_MESSAGE_SOURCE;
}
