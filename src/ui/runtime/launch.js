import { LAUNCH_ERRORS, parseLaunchError } from "../../shared/hub.js";

const LAUNCH_FIELDS = ["query", "send", "platforms"];
export function parseLaunchRequest(search) {
  const params = new URLSearchParams(search);
  if (!LAUNCH_FIELDS.some((key) => params.has(key))) return null;
  const send = params.get("send");
  if (send !== null && send !== "0" && send !== "1") throw Error(LAUNCH_ERRORS.invalidSend);
  const query = params.get("query") ?? "";
  const autoSend = send === "1";
  if (autoSend && !query.trim()) throw Error(LAUNCH_ERRORS.emptyQuery);
  const selected = params.get("platforms");
  if (selected === null) return { query, autoSend };
  const platforms = [
    ...new Set(
      selected
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ];
  if (platforms.length === 0) throw Error(LAUNCH_ERRORS.emptyPlatforms);
  return { query, autoSend, platforms };
}

// 同一页面只消费一次调用参数，避免刷新页面导致重复发送。
let launchState;
export function consumeLaunch() {
  if (launchState) return launchState;
  try {
    launchState = {
      request: parseLaunchRequest(window.location.search),
    };
  } catch (error) {
    launchState = {
      request: null,
      error: LAUNCH_ERRORS[parseLaunchError(error) ?? "invalidRequest"],
    };
  }
  try {
    const url = new URL(window.location.href);
    LAUNCH_FIELDS.some((key) => url.searchParams.has(key)) &&
      (LAUNCH_FIELDS.forEach((key) => url.searchParams.delete(key)),
      window.history.replaceState(window.history.state, "", url.href));
  } catch {
    launchState = {
      request: null,
      error: LAUNCH_ERRORS.consumeFailed,
    };
  }
  return launchState;
}
