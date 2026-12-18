// 登录页载入时通知扩展，并为尚未完成初始化的父页面补发一次。

import { HUB_MESSAGE_SOURCE as HUB_SOURCE } from "../shared/protocol.js";
import { LOGIN_PAGE_EVENT as LOGIN_PAGE } from "../shared/login-event.js";

const EXTENSION_ORIGIN = chrome.runtime.getURL("").replace(/\/$/, "");

function notifyLogin() {
  try {
    window.parent.postMessage(
      {
        source: HUB_SOURCE,
        action: LOGIN_PAGE,
      },
      EXTENSION_ORIGIN,
    );
  } catch {}
}

if (window.parent !== window) {
  const scheduleNotification = () => {
    setTimeout(notifyLogin, 0);
    setTimeout(notifyLogin, 1500);
  };
  if (document.readyState === "complete") {
    scheduleNotification();
  } else {
    window.addEventListener("load", scheduleNotification, {
      once: true,
    });
  }
}
