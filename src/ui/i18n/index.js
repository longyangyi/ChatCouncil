import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import enMessages from "./messages/en.json";
import zhCNMessages from "./messages/zh-CN.json";
import zhTWMessages from "./messages/zh-TW.json";
import esMessages from "./messages/es.json";
import ruMessages from "./messages/ru.json";
import frMessages from "./messages/fr.json";
import deMessages from "./messages/de.json";
import ptBRMessages from "./messages/pt-BR.json";
import jaMessages from "./messages/ja.json";
import koMessages from "./messages/ko.json";

export const LOCALE_ALIASES = {
  zh: "zh-CN",
  pt: "pt-BR",
};
i18next.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: {
    en: enMessages,
    zh: zhCNMessages,
    "zh-CN": zhCNMessages,
    "zh-TW": zhTWMessages,
    es: esMessages,
    ru: ruMessages,
    fr: frMessages,
    de: deMessages,
    pt: ptBRMessages,
    "pt-BR": ptBRMessages,
    ja: jaMessages,
    ko: koMessages,
  },
});
export const translations = i18next;
