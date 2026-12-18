// 主题和语言配置。优先使用手动语言，跟随系统时再处理地区代码和回退。
export const ThemeMode = {
  System: `system`,
  Light: `light`,
  Dark: `dark`,
};
export const Language = {
  System: `system`,
  English: `en`,
  Chinese_Simplified: `zh-CN`,
  Chinese_Traditional: `zh-TW`,
  Spanish: `es`,
  Russian: `ru`,
  French: `fr`,
  Germany: `de`,
  Portuguese_Brazil: `pt-BR`,
  Japanese: `ja`,
  Korean: `ko`,
};
const SUPPORTED_LANGUAGES = Object.values(Language);

export function normalizeLanguage(language) {
  if (language === `pt-PT`) {
    return `pt-BR`;
  }
  return typeof language == `string` && SUPPORTED_LANGUAGES.includes(language)
    ? language
    : `system`;
}

export function resolveLanguage(language, systemLanguage) {
  const normalized = normalizeLanguage(language);
  if (normalized !== `system`) return normalized;
  if (SUPPORTED_LANGUAGES.includes(systemLanguage)) return systemLanguage;
  const prefix = systemLanguage.slice(0, 2);
  if (prefix === `pt`) {
    return `pt-BR`;
  }
  return SUPPORTED_LANGUAGES.includes(prefix) ? prefix : `en`;
}

export function getExplicitLanguage(language) {
  const normalized = normalizeLanguage(language);
  return normalized === `system` ? undefined : normalized;
}
export const LANGUAGE_NAMES = {
  en: `English`,
  "zh-CN": `简体中文`,
  "zh-TW": `繁體中文`,
  es: `Español`,
  ru: `Русский`,
  fr: `Français`,
  de: `Deutsch`,
  "pt-BR": `Português`,
  ja: `日本語`,
  ko: `한국어`,
};
