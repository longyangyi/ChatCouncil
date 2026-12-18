import { filterToFive } from "../../shared/five.js";
import * as React from "react";
import { initializeConfigs, listenForConfigChange } from "../runtime/services.js";
import { expandPlatformGroups, tracker } from "../../shared/hub.js";

const PlatformContext = React.createContext(undefined);
async function loadPlatforms() {
  const config = filterToFive(await initializeConfigs());
  return {
    configs: config.chatApps,
    groups: expandPlatformGroups(config),
    byId: new Map(config.chatApps.map((app) => [app.id, app])),
  };
}
export function PlatformProvider({ children }) {
  const [platforms, setPlatforms] = React.useState();
  React.useEffect(() => {
    // 多次配置更新可能乱序返回。仅保留最后一次，并在卸载时使未完成的请求失效。
    let sequence = 0;
    const refresh = () => {
      const requestId = ++sequence;
      loadPlatforms().then(
        (result) => requestId === sequence && setPlatforms(result),
        (error) => tracker.error(error, "page"),
      );
    };
    refresh();
    const unsubscribe = listenForConfigChange(refresh);
    return () => {
      sequence = -1;
      unsubscribe();
    };
  }, []);
  return platforms ? (
    <PlatformContext.Provider value={platforms}>{children}</PlatformContext.Provider>
  ) : null;
}
export function usePlatforms() {
  const platformContext = React.useContext(PlatformContext);
  if (!platformContext) throw Error("useChatConfigs must be used within ChatConfigsProvider");
  return platformContext;
}
