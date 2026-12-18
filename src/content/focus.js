// 防止平台网页自动抢占统一输入框焦点。用户激活的焦点操作仍交给浏览器。

function preventAutofocus() {
  const allowFocus = () => document.hasFocus() && navigator.userActivation?.isActive;
  const focusElement = HTMLElement.prototype.focus;
  const focusWindow = window.focus;
  HTMLElement.prototype.focus = function (options) {
    if (allowFocus()) {
      focusElement.call(this, options);
    }
  };
  window.focus = function () {
    if (allowFocus()) {
      focusWindow.call(window);
    }
  };
  document
    .querySelectorAll("[autofocus]")
    .forEach((element) => element.removeAttribute("autofocus"));
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        mutation.target.removeAttribute("autofocus");
      } else {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element) {
            node.removeAttribute("autofocus");
            node
              .querySelectorAll("[autofocus]")
              .forEach((element) => element.removeAttribute("autofocus"));
          }
        }
      }
    }
  }).observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["autofocus"],
  });
}

export { preventAutofocus };
