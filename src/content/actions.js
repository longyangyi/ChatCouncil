// 执行平台配置中的操作序列。所有动作先经过参数校验，调用方可选择遇错停止。

import { isActionConfig as isValidAction } from "../shared/core.js";
import { findAllElements, findElement, describeSelector, isVisible, isDisabled } from "./dom.js";
import { waitFor, throwIfAborted, delay } from "./async.js";
import { clickControl, isSendReady } from "./send-controls.js";

const ACTION_TIMEOUT_MS = 5000;
const actionHandlers = {
  async waitForSendReady(params, context) {
    if (!context?.resolveSendButton) {
      return {
        type: "waitForSendReady",
        ok: false,
        detail: "send context unavailable",
      };
    }
    const button = await waitFor(
      () => {
        const candidate = context.resolveSendButton();
        return candidate && isSendReady(candidate, params.profile) ? candidate : null;
      },
      {
        timeout: params.timeout ?? 30000,
        signal: context?.signal,
      },
    );
    return {
      type: "waitForSendReady",
      ok: !!button,
      detail: button ? "send control ready" : "send control unavailable",
    };
  },
  async waitForAttachmentsReady(params, context) {
    const monitor = context?.attachments?.get(params.profile);
    return monitor
      ? {
          type: "waitForAttachmentsReady",
          ...(await monitor.wait(params, context?.signal)),
        }
      : {
          type: "waitForAttachmentsReady",
          ok: false,
          detail: "attachment context unavailable",
        };
  },
  async waitForEnabled(params, context) {
    return {
      type: "waitForEnabled",
      ok: !!(await waitFor(
        () => {
          const element = findElement(params.selector);
          return element && isVisible(element) && !isDisabled(element) ? element : null;
        },
        {
          timeout: params.timeout ?? ACTION_TIMEOUT_MS,
          signal: context?.signal,
        },
      )),
      detail: describeSelector(params.selector),
    };
  },
  async waitForElement(params, context) {
    return {
      type: "waitForElement",
      ok: !!(await waitFor(() => findElement(params.selector), {
        timeout: params.timeout ?? ACTION_TIMEOUT_MS,
        signal: context?.signal,
      })),
      detail: describeSelector(params.selector),
    };
  },
  async wait(params, context) {
    await delay(Number(params.duration) || 0, context?.signal);
    return {
      type: "wait",
      ok: true,
    };
  },
  async click(params, context) {
    const element = await waitFor(() => findElement(params.selector), {
      timeout: params.timeout ?? 0,
      signal: context?.signal,
    });
    if (element && !context?.signal?.aborted) {
      clickControl(element);
    }
    return {
      type: "click",
      ok: !!element,
      detail: describeSelector(params.selector),
    };
  },
  async clickIfPresent(params, context) {
    const element = findElement(params.selector);
    if (element && !context?.signal?.aborted) {
      clickControl(element);
    }
    return {
      type: "clickIfPresent",
      ok: true,
      detail: describeSelector(params.selector),
    };
  },
  async triggerClick(params, context) {
    return {
      ...(await actionHandlers.click(params, context)),
      type: "triggerClick",
    };
  },
  async clickWhenAppears(params, context) {
    waitFor(() => findElement(params.selector), {
      timeout: params.timeout ?? 30000,
      signal: context?.signal,
    }).then((element) => {
      if (element && !context?.signal?.aborted) {
        clickControl(element);
      }
    });
    return {
      type: "clickWhenAppears",
      ok: true,
      detail: describeSelector(params.selector),
    };
  },
  async clickButtonByText(params, context) {
    const text = String(params.text ?? "");
    const button = await waitFor(
      () =>
        Array.from(document.querySelectorAll('button, [role="button"]')).find((element) =>
          (element.textContent || "").includes(text),
        ),
      {
        timeout: params.timeout ?? 0,
        signal: context?.signal,
      },
    );
    if (button && !context?.signal?.aborted) {
      clickControl(button);
    }
    return {
      type: "clickButtonByText",
      ok: !!button,
      detail: text,
    };
  },
  async injectStyle(params) {
    const css = String(params.css ?? "");
    if (!css) {
      return {
        type: "injectStyle",
        ok: false,
      };
    }
    const style = document.createElement("style");
    style.setAttribute("data-sch-style", "");
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
    return {
      type: "injectStyle",
      ok: true,
    };
  },
  async setAttribute(params) {
    const element = findElement(params.selector);
    if (element) {
      element.setAttribute(String(params.name), String(params.value ?? ""));
    }
    return {
      type: "setAttribute",
      ok: !!element,
      detail: describeSelector(params.selector),
    };
  },
  async findAndSetDataId(params) {
    const element = findElement(params.selector);
    if (element) {
      element.setAttribute("data-id", String(params.dataId));
    }
    return {
      type: "findAndSetDataId",
      ok: !!element,
      detail: describeSelector(params.selector),
    };
  },
  async findParentAndSetDataId(params) {
    const element = findElement(params.selector)?.parentElement ?? null;
    if (element) {
      element.setAttribute("data-id", String(params.dataId));
    }
    return {
      type: "findParentAndSetDataId",
      ok: !!element,
      detail: describeSelector(params.selector),
    };
  },
  async findLastAndSetDataId(params) {
    const matches = findAllElements({
      selector: params.selector,
      root: params.rootSelector,
    });
    const element = matches[matches.length - 1] ?? null;
    if (element) {
      element.setAttribute("data-id", String(params.dataId));
    }
    return {
      type: "findLastAndSetDataId",
      ok: !!element,
      detail: describeSelector(params.selector),
    };
  },
};

async function runAction(action, context) {
  throwIfAborted(context?.signal);
  const type = String(action?.type);
  if (!isValidAction(action, true)) {
    console.warn("[AI评审团] Invalid action:", action);
    return {
      type,
      ok: false,
      detail: "invalid action parameters",
    };
  }
  const handler = actionHandlers[action.type];
  try {
    return await handler(action.params, context);
  } catch (error) {
    console.warn("[AI评审团] Action failed:", action.type, error);
    return {
      type: action.type,
      ok: false,
      detail: error?.message,
    };
  }
}

async function runActions(actions, stage, { stopOnFailure = false, context } = {}) {
  if (!actions?.length) {
    return [];
  }
  const results = [];
  for (const action of actions) {
    throwIfAborted(context?.signal);
    const result = await runAction(action, context);
    throwIfAborted(context?.signal);
    results.push(result);
    if (
      !result.ok &&
      (console.debug(`[AI评审团] ${stage} action did not apply`, result), stopOnFailure)
    ) {
      break;
    }
  }
  return results;
}

export { runActions };
