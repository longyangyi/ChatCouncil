import { DEFAULT_OPTIONS, ThemeMode, resolveLanguage } from "../../shared/hub.js";
import { client, optionsStore } from "../runtime/hub.js";
import * as React from "react";
export const resolveLocale = (locale) => resolveLanguage(locale, client.language());
function useMediaQuery(mode) {
  const [dark, setDark] = React.useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  React.useEffect(() => {
    document.documentElement.style.colorScheme =
      mode === ThemeMode.Dark ? "dark" : mode === ThemeMode.Light ? "light" : "light dark";
    const t = window.matchMedia("(prefers-color-scheme: dark)");
    const r = () => setDark(t.matches);
    r();
    t.addEventListener("change", r);
    return () => t.removeEventListener("change", r);
  }, [mode]);
  React.useLayoutEffect(() => {
    document.documentElement.dataset.theme =
      mode === ThemeMode.Dark || ((mode == null || mode === ThemeMode.System) && dark)
        ? "dark"
        : "light";
  }, [mode, dark]);
  return dark;
}
export function useOptions() {
  const options = React.useSyncExternalStore(optionsStore.subscribe, optionsStore.get);
  const prefersDark = useMediaQuery(options?.themeMode);
  const followSystem = !options || options.themeMode === ThemeMode.System;
  return {
    options,
    locale: options && resolveLocale(options.language),
    isDarkMode: followSystem ? prefersDark : options.themeMode === ThemeMode.Dark,
    colMaxCount: options?.colMaxCount,
    sendBarPosition: options?.sendBarPosition ?? DEFAULT_OPTIONS.sendBarPosition,
    sidebarCollapsed: options?.sidebarCollapsed ?? false,
    primaryColor: options?.primaryColor,
    setOptions: optionsStore.patch,
  };
}
