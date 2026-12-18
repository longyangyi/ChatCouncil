// 检测平台是否正在等待登录或验证。编辑器就绪后只检查阻塞页面的对话框。

import {
  VERIFICATION_SELECTOR as VERIFICATION_SELECTORS,
  isLoginPath,
  isLoginLabel as isLoginText,
} from "../shared/login.js";
import { isVisible } from "./dom.js";

const LOGIN_ACTIONS = 'button, a[href], [role="button"], [role="link"], [role="tab"]';
const AUTH_FIELDS =
  'input[type="password"], input[autocomplete="current-password"], input[autocomplete="one-time-code"]';
const MODALS = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
const MAX_LOGIN_ACTIONS = 400;

function hasAuthField(root) {
  for (const field of root.querySelectorAll(AUTH_FIELDS)) {
    if (isVisible(field)) {
      return true;
    }
  }
  return false;
}

function hasLoginAction(root) {
  let count = 0;
  for (const element of root.querySelectorAll(LOGIN_ACTIONS)) {
    if (++count > MAX_LOGIN_ACTIONS) {
      return false;
    }
    const label = element.innerText || element.getAttribute("aria-label") || "";
    if (isLoginText(label) && isVisible(element)) {
      return true;
    }
  }
  return false;
}

function detectGate(ready, root = document) {
  if (!ready) {
    return isLoginPath(location.pathname) || hasAuthField(root) || hasLoginAction(root)
      ? "login"
      : root.querySelector(VERIFICATION_SELECTORS)
        ? "verification"
        : null;
  }
  for (const modal of root.querySelectorAll(MODALS)) {
    if (isVisible(modal) && (hasAuthField(modal) || hasLoginAction(modal))) {
      return "login";
    }
  }
  return null;
}

export { detectGate };
