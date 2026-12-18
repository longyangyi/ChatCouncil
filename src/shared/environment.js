// 通用环境检测及平台配置所支持的输入、发送与附件操作。

export function createId() {
  return typeof crypto.randomUUID == `function`
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) =>
        word.toString(16).padStart(8, `0`),
      ).join(``);
}

export function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function compareVersions(left, right) {
  const leftParts = left.split(`.`).map(Number);
  const rightParts = right.split(`.`).map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const a = leftParts[index] ?? 0;
    const b = rightParts[index] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}
const EXTENSION_ORIGIN_PATTERN = /^(chrome-extension|moz-extension|extension):\/\//;

export function isExtensionOrigin(origin) {
  return EXTENSION_ORIGIN_PATTERN.test(origin);
}

export function hasExtensionParent() {
  const origin = window.location.ancestorOrigins?.[0];
  return !!origin && isExtensionOrigin(origin);
}

export function detectBrowser() {
  const agent = navigator.userAgent.toLowerCase();
  if (agent.includes(`edg`)) {
    return `Edge`;
  }
  if (agent.includes(`chrome`)) {
    return `Chrome`;
  }
  if (agent.includes(`firefox`)) {
    return `Firefox`;
  }
  return agent.includes(`safari`) ? `Safari` : `Other`;
}
export const isMac = /mac/i.test(navigator.platform || navigator.userAgent);
export const ATTACHMENT_READY_PROFILES = [
  `zhihu`,
  `copilot`,
  `qwen-chat`,
  `zai`,
  `metaso`,
  `longcat`,
  `yuewen`,
  `diandian`,
];
export const SEND_READY_PROFILES = [`chatglm`, `deepseek`];
export const INPUT_METHODS = [`text`, `paste`, `input`, `pasteAndText`, `execCommand`];
export const SEND_METHODS = [`click`, `enter`, `ctrlEnter`];
export const ATTACH_METHODS = [`input`, `drop`, `paste`];
export const SELECTOR_FIELDS = [
  `inputSelector`,
  `sendButtonSelector`,
  `fileInputSelector`,
  `scrollContainerSelector`,
];
export const ACTION_FIELDS = [
  `readyActions`,
  `inputActions`,
  `fileInputActions`,
  `sendActions`,
  `fileSendActions`,
  `newChatActions`,
];
