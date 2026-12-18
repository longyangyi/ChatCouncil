// 搜索结果页可能使用不同的输入框和回答节点。优先使用显式配置。

import { hasSelector } from "./dom.js";

const GOOGLE_INPUT_PLATES = ["aim-zero-state-input-plate", "aim-mars-input-plate"];
const GOOGLE_ANSWER = '[data-scope-id="turn"]:is([data-dvz-sf="aim"], [data-dvz-sf="aio"])';
const BING_INPUT = 'form#sb_form :is(input[type="search"], textarea)#sb_form_q[name="q"]';
const BING_ANSWER = ".cht_txt_cont .cht_ans_root:has(.cht_text)";

function bingSendSelector(element) {
  if (element.matches('form#sb_form :is(input[type="search"], textarea)#sb_form_q[name="q"]')) {
    return '#sb_form #sb_hp_go, #sb_form button.search_arrow_icon[type="submit"]';
  }
  if (element.matches('textarea.b_csb_input[id^="b_copilot_composer_"]')) {
    return "button.b_csb_submit";
  }
}

function configureSearchComposer(config, input, hasFiles) {
  if (
    config.sendMethod ||
    hasSelector(config.sendButtonSelector) ||
    config.discovery?.sendButton === false ||
    config.sendActions?.length
  ) {
    return config;
  }
  const plate = GOOGLE_INPUT_PLATES.find((id) => input.closest(`[data-xid="${id}"]`));
  const selector = plate
    ? `[data-xid="${plate}"] button[data-xid="input-plate-send-button"]`
    : bingSendSelector(input);
  return selector
    ? {
        ...config,
        sendButtonSelector: selector,
        sendActions: [
          {
            type: "waitForSendReady",
            params:
              plate && hasFiles
                ? {}
                : {
                    timeout: 5000,
                  },
          },
        ],
      }
    : config;
}

function detectReplyProfile() {
  if (document.querySelector(BING_ANSWER)) {
    return {
      answerSelector: BING_ANSWER,
    };
  }
  if (document.querySelector(GOOGLE_ANSWER)) {
    return {
      answerSelector: GOOGLE_ANSWER,
      contentSelector: '[data-container-id="main-col"]',
      copyButtonSelector:
        ':is([data-container-id="main-col"], [data-dvz-sf="aio"] [data-subtree="aimc"]) [data-ignore-copy] button:has(svg path[d^="M277 334C265 345"])',
      excludeSelector: "[data-ignore-copy], [data-rfsp][data-skip-highlighting]",
    };
  }
}

export { BING_INPUT, configureSearchComposer, detectReplyProfile };
