import enLocale from "antd/locale/en_US";
import zhCNLocale from "antd/locale/zh_CN";
import zhTWLocale from "antd/locale/zh_TW";
import esLocale from "antd/locale/es_ES";
import ruLocale from "antd/locale/ru_RU";
import frLocale from "antd/locale/fr_FR";
import deLocale from "antd/locale/de_DE";
import ptBRLocale from "antd/locale/pt_BR";
import jaLocale from "antd/locale/ja_JP";
import koLocale from "antd/locale/ko_KR";

const COMPONENT_LOCALES = {
  en: enLocale,
  "zh-CN": zhCNLocale,
  "zh-TW": zhTWLocale,
  es: esLocale,
  ru: ruLocale,
  fr: frLocale,
  de: deLocale,
  "pt-BR": ptBRLocale,
  ja: jaLocale,
  ko: koLocale,
};
export const getComponentLocale = (locale) => (locale && COMPONENT_LOCALES[locale]) || enLocale;
