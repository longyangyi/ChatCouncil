// 主世界入口。页面事件、复制与附件分发仅在确认父页面后启用。

import { hasExtensionParent } from "../shared/environment.js";
import "../shared/protocol.js";
import {
  requestParent,
  notifyParent,
  connectToParent as waitForParent,
} from "../shared/frame-bridge.js";
import "../shared/reply-validation.js";
import "../shared/reply-events.js";
import { installFileReceiver } from "./file-receiver.js";
import { installReplyCapture } from "./reply-capture.js";
import { preventAutofocus } from "./focus.js";
import { installCookieAdapter } from "./session.js";

function handleFrameErrors() {
  window.addEventListener(
    "error",
    (event) => {
      if (event.error instanceof DOMException && event.error.name === "SecurityError") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  window.addEventListener("unhandledrejection", (event) => {
    if (event.reason instanceof DOMException && event.reason.name === "SecurityError") {
      event.preventDefault();
    }
  });
}

function observeIntent() {
  window.addEventListener(
    "pointerdown",
    (event) => {
      if (event.isTrusted) {
        notifyParent("intentObserved", {
          source: "iframe-pointer",
        });
      }
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted) {
        notifyParent("intentObserved", {
          source: "iframe-keyboard",
        });
      }
    },
    true,
  );
  let lastWheelAt = 0;
  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const now = Date.now();
      if (!(now - lastWheelAt < 200)) {
        lastWheelAt = now;
        notifyParent("intentObserved", {
          source: "iframe-wheel",
        });
      }
    },
    {
      capture: true,
      passive: true,
    },
  );
}

function initializeFrame() {
  handleFrameErrors();
  preventAutofocus();
  installFileReceiver();
  installReplyCapture();
  observeIntent();
}

const embedded = hasExtensionParent();

function setupCookies() {
  installCookieAdapter({
    confirmExpiry: (reason) => requestParent("confirmChatGLMExpiry", reason),
    sessionLost: () => notifyParent("chatGLMSessionLost"),
  });
}

if (embedded) {
  setupCookies();
}

waitForParent().then((connected) => {
  if (connected) {
    if (!embedded) {
      setupCookies();
    }
    initializeFrame();
  }
});
