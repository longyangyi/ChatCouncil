import { defaultWorkspaceName } from "../../shared/workspace/defaults.js";
import { uniqueWorkspaceName } from "../../shared/workspace/identity.js";

// 保留旧名称及用户输入的文字，仅对没有名称的旧对话补上默认名。
export function conversationName(preset, language) {
  return preset.name?.trim() || defaultWorkspaceName(language);
}
export function freshName(presets, language) {
  return uniqueWorkspaceName(
    defaultWorkspaceName(language),
    presets.map((preset) => ({ id: preset.id, name: conversationName(preset, language) })),
  );
}
