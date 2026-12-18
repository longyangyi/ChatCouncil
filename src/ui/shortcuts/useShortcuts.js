import * as React from "react";
import { shortcutStore } from "../runtime/hub.js";
export const useShortcuts = () =>
  React.useSyncExternalStore(shortcutStore.subscribe, shortcutStore.get);
