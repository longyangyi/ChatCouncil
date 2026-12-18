import "./i18n/index.js";
import { useOptions } from "./hooks/useOptions.js";
import { ConfigProvider, theme } from "antd";
import { getComponentLocale } from "./i18n/component-locale.js";
import * as ReactDOMClient from "react-dom/client";
import { App } from "./workspace/Workspace.jsx";

function ThemeProvider({ children }) {
  const { isDarkMode, locale } = useOptions();
  return (
    <ConfigProvider
      theme={{
        hashed: false,
        token: {
          colorPrimary: isDarkMode ? "#65c9b4" : "#11695e",
          borderRadius: 10,
          colorBgElevated: isDarkMode ? "#1c2828" : "#ffffff",
        },
        algorithm: isDarkMode ? theme.darkAlgorithm : theme.defaultAlgorithm,
      }}
      locale={getComponentLocale(locale)}
    >
      {children}
    </ConfigProvider>
  );
}
ConfigProvider.config({
  holderRender: (e) => <ThemeProvider>{e}</ThemeProvider>,
});
ReactDOMClient.createRoot(document.getElementById("app")).render(
  <ThemeProvider>
    <App />
  </ThemeProvider>,
);
