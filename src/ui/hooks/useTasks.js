import { hubTasks } from "../runtime/hub.js";
import * as React from "react";
export const beginTask = hubTasks.begin;
export const isBusy = hubTasks.isBusy;
export const isLayoutBusy = hubTasks.isLayoutBusy;
export const waitForLayoutIdle = hubTasks.waitForLayoutIdle;
export function useIsBusy() {
  return React.useSyncExternalStore(hubTasks.subscribe, hubTasks.isBusy);
}
