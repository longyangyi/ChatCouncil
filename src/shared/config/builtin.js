// 五站的内置页面适配配置，随扩展更新。
export const BUILTIN_CONFIG = {
  schemaVersion: 2,
  minExtensionVersion: "2.10.0",
  version: "26121501",
  chatApps: [
    {
      id: "ChatGPT",
      url: "https://chatgpt.com/",
      replyExtraction: {
        answerSelector:
          '[data-talvt-turn-state]:has([data-content-search-unit-key$=":assistant"]), article:has([data-content-search-unit-key$=":assistant"]), [data-content-search-unit-key$=":assistant"], article:has([data-message-author-role="assistant"]), [data-message-author-role="assistant"]',
        contentSelector: '[data-markdown-text-style="assistant-message"], .markdown',
        copyButtonSelector:
          '[data-testid="copy-turn-action-button"], :scope > .turn-action-controls button:has(svg path[d^="M13.468 11.1216"])',
        excludeSelector: '[data-markdown-copy="exclude"]',
      },
    },
    {
      id: "Gemini",
      url: "https://gemini.google.com/app",
      replyExtraction: {
        answerSelector:
          'model-response, model-response-content, .model-response-text, .conversation-container .response-content, .conversation-container message-content, .chat-history message-content, message-content[id^="message-content-id-"]',
        copyButtonSelector:
          'message-actions copy-button button, message-actions button[data-test-id="copy-button"]',
        excludeSelector:
          "thinking-overlay, model-thoughts, .thoughts-content, .thoughts-container, .thinking-content, .reasoning-content, .model-response-label-announcer, .cdk-visually-hidden, .screen-reader-model-response-label, .response-footer, .code-block-decoration, .code-block-header, code-block-header, message-actions, copy-button, copy-table-button, regenerate-button, sources-list, mat-icon",
      },
    },
    {
      id: "HunYuan",
      url: "https://yuanbao.tencent.com/",
      replyExtraction: {
        answerSelector: ".agent-chat__list__item--ai .agent-chat__bubble--ai",
        copyButtonSelector: '.agent-chat__conv--ai__toolbar [class*="ToolbarCopy_icon__"]',
        contentSelector: ".agent-chat__conv--ai__speech_show .hyc-common-markdown",
      },
      fileInputActions: [
        {
          type: "click",
          params: {
            selector: "button[data-new-input-control='add-tools-trigger']",
            timeout: 5000,
          },
        },
        {
          type: "click",
          params: {
            selector: "button[role='menuitem']:has(svg path[d^='M28.8398 6.39941'])",
            timeout: 5000,
          },
        },
        {
          type: "waitForElement",
          params: {
            selector: "input[type='file'][accept*='.png']",
            timeout: 5000,
          },
        },
        {
          type: "wait",
          params: {
            duration: 2000,
          },
        },
      ],
      fileInputSelector: "input[type='file'][accept*='.png']",
      attachMethod: "input",
    },
    {
      id: "ChatGLM",
      url: "https://chatglm.cn/",
      replyExtraction: {
        copyButtonSelector:
          '.message-toolbar--assistant button:has(svg path[d^="M11.332 6c"]), button.icon-btn:not(.markdown-body *, .code-preview *):has(svg path[d^="M11.332 6c"])',
      },
      fileSendActions: [
        {
          type: "waitForSendReady",
          params: {
            profile: "chatglm",
            timeout: 60000,
          },
        },
      ],
    },
    {
      id: "DeepSeek",
      url: "https://chat.deepseek.com/",
      replyExtraction: {
        answerSelector: "[data-virtual-list-item-key]:has(.ds-assistant-message-main-content)",
        contentSelector: ".ds-assistant-message-main-content",
        copyButtonSelector:
          '[role="button"]:has(.ds-cross-fade):not(.ds-assistant-message-main-content [role="button"])',
      },
      fileSendActions: [
        {
          type: "waitForSendReady",
          params: {
            profile: "deepseek",
            timeout: 30000,
          },
        },
      ],
      automation: {
        excludedPathPrefixes: ["/sign_in", "/sign_up"],
      },
    },
  ],
  chatGroups: [
    {
      id: "international",
      chatAppIds: ["ChatGPT", "Gemini"],
    },
    {
      id: "chinese",
      chatAppIds: ["HunYuan", "ChatGLM", "DeepSeek"],
    },
  ],
};
