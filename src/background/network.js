import { createSerialQueue as createQueue } from "../shared/hub.js";
import {
  resolveLoginSite as getProbeSite,
  LOGIN_CHECK_QUERY as LOGIN_CHECK_SUFFIX,
} from "../shared/login.js";

import { siteScope } from "./site-scope.js";

// 保留内置站点和登录跳转所需的嵌入规则。规则从 1 编号，每次启动替换旧扩展遗留的规则。
function frameResponseHeaders() {
  return [
    {
      header: "X-Frame-Options",
      operation: "remove",
    },
    {
      header: "Content-Security-Policy",
      operation: "remove",
    },
  ];
}

function createPlatformRule(initiatorDomains, requestDomains, resourceTypes) {
  const condition = {
    initiatorDomains,
    requestDomains,
    ...(resourceTypes
      ? {
          resourceTypes,
        }
      : {
          excludedResourceTypes: ["websocket"],
        }),
  };
  return {
    action: {
      type: "modifyHeaders",
      requestHeaders: [
        {
          header: "Sec-Fetch-Dest",
          operation: "set",
          value: "document",
        },
        {
          header: "Sec-Fetch-Site",
          operation: "set",
          value: "same-origin",
        },
      ],
      responseHeaders: frameResponseHeaders(),
    },
    condition,
  };
}

function buildNetworkRules(apps, hubHost) {
  const { platforms, frameHosts, requestDomains } = siteScope(apps);
  if (!frameHosts.length) return [];
  const rules = [
    createPlatformRule([hubHost], requestDomains),
    createPlatformRule(frameHosts, requestDomains, ["sub_frame"]),
  ];
  for (const app of platforms) {
    if (getProbeSite(app, app.url)) {
      rules.push({
        priority: 2,
        condition: {
          initiatorDomains: [hubHost],
          resourceTypes: ["sub_frame"],
          urlFilter: "|" + app.url + LOGIN_CHECK_SUFFIX + "|",
          isUrlFilterCaseSensitive: true,
        },
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            {
              header: "Cookie",
              operation: "remove",
            },
          ],
          responseHeaders: [
            {
              header: "Set-Cookie",
              operation: "remove",
            },
            {
              header: "Clear-Site-Data",
              operation: "remove",
            },
            {
              header: "Location",
              operation: "remove",
            },
            {
              header: "Refresh",
              operation: "remove",
            },
            {
              header: "Content-Type",
              operation: "set",
              value: "text/plain",
            },
          ],
        },
      });
    }
    for (let rule of app.networkRules ?? []) {
      const condition = rule.condition;
      rules.push(
        condition && !condition.resourceTypes && !condition.excludedResourceTypes
          ? {
              ...rule,
              condition: {
                ...condition,
                excludedResourceTypes: ["websocket"],
              },
            }
          : rule,
      );
    }
  }
  return rules.map((rule, index) => ({
    ...rule,
    id: index + 1,
    priority: rule.priority ?? 1,
  }));
}

const enqueueRules = createQueue();
const replaceNetworkRules = (rules) =>
  enqueueRules(async () => {
    const previous = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: previous.map((rule) => rule.id),
      addRules: rules,
    });
    const sessionRules = await chrome.declarativeNetRequest.getSessionRules();
    if (sessionRules.length) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: sessionRules.map((rule) => rule.id),
      });
    }
  });

export { buildNetworkRules, replaceNetworkRules };
