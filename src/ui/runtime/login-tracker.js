import { chatRegistry, chatStatus } from "./hub.js";

const LOGIN_POLL_MS = 1000;
const LOGIN_EXPIRY_MS = 1800000;
const pendingLogins = new Map();
let loginTimer;
const isWindowActive = () => document.visibilityState === "visible" && document.hasFocus();
function checkReturnFromLogin(active = isWindowActive(), tabActivated = false) {
  for (let [instanceId, login] of pendingLogins)
    Date.now() - login.since > LOGIN_EXPIRY_MS
      ? pendingLogins.delete(instanceId)
      : active
        ? (login.left === "page" || (login.left === "tab" && tabActivated)) &&
          (pendingLogins.delete(instanceId),
          chatStatus.get(instanceId).ready || chatRegistry.get(instanceId)?.reload())
        : (login.left ||= "page");
  pendingLogins.size ||
    (clearInterval(loginTimer),
    (loginTimer = undefined),
    window.removeEventListener("focus", handleFocusChange),
    window.removeEventListener("blur", handleFocusChange),
    document.removeEventListener("visibilitychange", handleFocusChange));
}
const handleFocusChange = () => checkReturnFromLogin();
export function onTabActivated(active) {
  if (pendingLogins.size) {
    if (active) checkReturnFromLogin(true, true);
    else for (let login of pendingLogins.values()) login.left = "tab";
  }
}
export function watchLogin(instanceId) {
  pendingLogins.set(instanceId, {
    left: false,
    since: Date.now(),
  });
  !loginTimer &&
    ((loginTimer = setInterval(handleFocusChange, LOGIN_POLL_MS)),
    window.addEventListener("focus", handleFocusChange),
    window.addEventListener("blur", handleFocusChange),
    document.addEventListener("visibilitychange", handleFocusChange));
}
