import { useLatest } from "../hooks/useLatest.js";
import * as React from "react";

const listeners = new Map();
function subscribe(event, handler) {
  let handlers = listeners.get(event);
  handlers || listeners.set(event, (handlers = new Set()));
  handlers.add(handler);
  return () => void handlers.delete(handler);
}
function emit(event, ...args) {
  for (let handler of [...(listeners.get(event) ?? [])])
    try {
      const result = handler(...args);
      result instanceof Promise &&
        result.catch((error) => console.error(`Error in "${event}" listener:`, error));
    } catch (error) {
      console.error(`Error in "${event}" listener:`, error);
    }
}
export const hubEvents = {
  on: subscribe,
  emit,
};
export function useHubEvent(event, handler) {
  const latest = useLatest(handler);
  React.useEffect(() => subscribe(event, (...args) => latest.current(...args)), [event]);
}
