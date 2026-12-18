// 默认偏好和首次启动时的平台组合。
export const DEFAULT_OPTIONS = {
  layoutPresets: [],
  activeLayoutPresetId: ``,
  layoutRevision: 0,
  colMaxCount: 0,
  sendBarPosition: `bottom`,
  councilMode: "manual",
  sidebarCollapsed: false,
  keepSpacesAlive: true,
  themeMode: `system`,
  language: `system`,
  primaryColor: `#11695e`,
};
const DEFAULT_WORKSPACE_NAMES = {
  "zh-CN": "新对话",
  "zh-TW": "新聊天",
  en: "New chat",
  de: "Neuer Chat",
  es: "Nuevo Chat",
  fr: "Nouveau Chat",
  ja: "新しいチャット",
  ko: "새 채팅",
  "pt-BR": "Nova Conversa",
  ru: "Новый чат",
};

export function defaultWorkspaceName(language) {
  const name = DEFAULT_WORKSPACE_NAMES[language];
  return typeof name == `string` ? name : DEFAULT_WORKSPACE_NAMES.en;
}
