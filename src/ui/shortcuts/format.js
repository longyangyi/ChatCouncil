import { formatShortcut, formatShortcutKey } from "../../shared/core.js";
import { isMac } from "../../shared/environment.js";

export function formatBinding(binding, label) {
  return formatShortcutKey(binding, label, isMac);
}
export function shortcutLabel(config, action, index) {
  return formatShortcut(config, action, index, isMac);
}
