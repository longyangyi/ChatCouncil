// 快捷键配置包括普通指令、带数字的指令以及桌面端窗口快捷键。
import { isHubMessage } from "./protocol.js";
export const FIXED_SHORTCUT_ACTIONS = [
  `focusInput`,
  `newChat`,
  `summarize`,
  `closeChat`,
  `reloadChat`,
];
export const INDEXED_SHORTCUT_ACTIONS = [`switchLayout`];
export const SHORTCUT_ACTIONS = [...FIXED_SHORTCUT_ACTIONS, ...INDEXED_SHORTCUT_ACTIONS];
export const PANEL_SHORTCUT_ACTIONS = [`closeChat`, `reloadChat`];
export const DEFAULT_SHORTCUT_CONFIG = {
  sendKeyMode: `enter`,
};
const DIGIT_CODE = /^Digit(\d)$/;
export const DEFAULT_SHORTCUT_KEYS = {
  focusInput: {
    alt: true,
    code: `KeyK`,
  },
  newChat: {
    alt: true,
    code: `KeyN`,
  },
  summarize: {
    alt: true,
    code: `KeyS`,
  },
  closeChat: {
    alt: true,
    code: `KeyW`,
  },
  reloadChat: {
    alt: true,
    code: `KeyR`,
  },
  switchLayout: {
    cmdOrCtrl: true,
    shift: true,
    codePattern: DIGIT_CODE,
  },
};

export function isShortcutAction(action) {
  return SHORTCUT_ACTIONS.includes(action);
}

export function isIndexedShortcut(action) {
  return INDEXED_SHORTCUT_ACTIONS.includes(action);
}

export function isPanelShortcut(action) {
  return PANEL_SHORTCUT_ACTIONS.includes(action);
}

export function resolveShortcuts(config = DEFAULT_SHORTCUT_CONFIG) {
  const overrides = config.shortcuts ?? {};
  const keys = {
    ...DEFAULT_SHORTCUT_KEYS,
  };
  for (let action of SHORTCUT_ACTIONS) {
    const override = overrides[action];
    if (!override) continue;
    const defaults = DEFAULT_SHORTCUT_KEYS[action];
    const modifiers = {
      cmdOrCtrl: override.cmdOrCtrl ?? defaults.cmdOrCtrl,
      alt: override.alt ?? defaults.alt,
      shift: override.shift ?? defaults.shift,
    };
    keys[action] = override.disabled
      ? {
          ...defaults,
          disabled: true,
        }
      : defaults.codePattern
        ? {
            ...defaults,
            ...modifiers,
          }
        : {
            ...modifiers,
            code: override.code ?? defaults.code,
          };
  }
  return {
    sendKeyMode: config.sendKeyMode || `enter`,
    keys,
  };
}
export const DEFAULT_SHORTCUTS = resolveShortcuts();

function matchShortcutKey(shortcut, event) {
  if (
    shortcut.disabled ||
    !!shortcut.cmdOrCtrl !== (event.metaKey || event.ctrlKey) ||
    !!shortcut.alt !== event.altKey ||
    !!shortcut.shift !== event.shiftKey
  ) {
    return false;
  }
  return shortcut.code
    ? event.code === shortcut.code
    : (shortcut.codePattern && event.code.match(shortcut.codePattern)) || false;
}

export function matchShortcut(event, shortcuts) {
  for (let action of SHORTCUT_ACTIONS) {
    const match = matchShortcutKey(shortcuts.keys[action], event);
    if (match)
      return {
        action,
        matchObj: match === true ? null : Array.from(match),
      };
  }
  return null;
}
export const GLOBAL_SHORTCUT_ACTIONS = [`toggleWindow`];
export const DEFAULT_GLOBAL_SHORTCUTS = {
  toggleWindow: {
    alt: true,
    shift: true,
    code: `Space`,
  },
};

export function resolveGlobalShortcut(action, config = DEFAULT_SHORTCUT_CONFIG) {
  const defaults = DEFAULT_GLOBAL_SHORTCUTS[action];
  const override = config.shortcuts?.[action];
  return override
    ? override.disabled
      ? {
          ...defaults,
          disabled: true,
        }
      : {
          cmdOrCtrl: override.cmdOrCtrl ?? defaults.cmdOrCtrl,
          alt: override.alt ?? defaults.alt,
          shift: override.shift ?? defaults.shift,
          code: override.code ?? defaults.code,
        }
    : defaults;
}

export function formatShortcutKey(shortcut, digit, mac = false) {
  const parts = [];
  if (shortcut.cmdOrCtrl) {
    parts.push(mac ? `⌘` : `Ctrl`);
  }
  if (shortcut.alt) {
    parts.push(mac ? `⌥` : `Alt`);
  }
  if (shortcut.shift) {
    parts.push(mac ? `⇧` : `Shift`);
  }
  if (shortcut.code) {
    parts.push(shortcut.code.replace(`Key`, ``).replace(`Digit`, ``));
  } else {
    if (digit !== undefined) {
      parts.push(String(digit));
    }
  }
  return parts.join(mac ? `` : `+`);
}

export function formatShortcut(shortcuts, action, digit, mac = false) {
  const key = shortcuts.keys[action];
  return !key || key.disabled ? `` : formatShortcutKey(key, digit, mac);
}
export const CONTENT_SHORTCUT_ACTION = `contentShortcut`;
export const SHORTCUT_TRIGGERED_EVENT = `shortcutTriggered`;

export function isShortcutPayload(value) {
  if (!value || typeof value != `object`) return false;
  const payload = value;
  return (
    typeof payload.instanceId == `string` &&
    payload.instanceId.length > 0 &&
    payload.instanceId.length <= 128 &&
    isShortcutAction(payload.action) &&
    (payload.matchObj === undefined ||
      (Array.isArray(payload.matchObj) &&
        payload.matchObj.length <= 3 &&
        payload.matchObj.every((text) => typeof text == `string` && text.length <= 32)))
  );
}

export function isShortcutEvent(message) {
  return (
    isHubMessage(message) &&
    message.event === `shortcutTriggered` &&
    Number.isInteger(message.tabId) &&
    isShortcutPayload(message)
  );
}
