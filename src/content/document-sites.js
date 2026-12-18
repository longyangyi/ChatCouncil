// 平台只提供 DOM 线索，上传完成仍须依据本轮新卡片判断。所有站点都保留通用后备逻辑。
import { isVisible, isDisabled, normalizeText, OperationError } from "./dom.js";
import { waitFor, throwIfAborted } from "./async.js";

const sites = new Map([
  [
    "ChatGPT",
    {
      editor: "#prompt-textarea[contenteditable=true],textarea#prompt-textarea",
      shell: 'form,[data-type="unified-composer"],[data-testid="composer"],#composer-background',
      file: '#upload-files,input[data-testid="file-upload"],input[data-testid="upload-files"]',
      trigger:
        '#composer-plus-btn,button[data-testid="composer-plus-btn"],button[aria-label="Add files and more"],button[aria-label="添加文件等"]',
      local:
        '[data-testid="upload-files"],[data-testid="upload-file"],[data-testid="local-file-upload"]',
      send: 'button[data-testid="send-button"],button#composer-submit-button[aria-label*="发送"],button#composer-submit-button[aria-label*="Send" i]',
    },
  ],
  [
    "Gemini",
    {
      editor:
        "rich-textarea .ql-editor[contenteditable=true],.text-input-field .ql-editor[contenteditable=true],.ql-editor[role=textbox][contenteditable=true]",
      shell:
        "input-area-v2,input-area,input-container,.input-area-container,.input-area,.text-input-field,form",
      file: 'images-files-uploader input.hidden-file-input,input[data-test-id="file-input"],input[data-test-id="local-file-input"],input.upload-file-input',
      trigger:
        'button[data-test-id="upload-files-button"],button[data-test-id="upload-file-button"],button[aria-label="Open upload file menu"],button[aria-label="打开文件上传菜单"],button[aria-label="上传文件"],button[aria-label="上传和工具"],button[aria-label="Uploads and tools"]',
      local:
        '[data-test-id="local-images-files-uploader-button"],[data-test-id="upload-local-files"],[data-test-id="local-files-uploader-button"]',
      send: 'button.send-button,.send-button.submit,button[data-test-id="send-button"],button[data-testid="send-button"],button[data-test-id="send-message-button"],button[data-test-id="send-message"],[role="button"].send-button,send-button button',
    },
  ],
  [
    "HunYuan",
    {
      localMenu: true,
      editor:
        "[data-new-input-card] .ql-editor[contenteditable=true],#searchbar-editor .ql-editor[contenteditable=true],.ql-editor[enterkeyhint=send][contenteditable=true]",
      shell:
        "[data-new-input-card],#searchbar-editor,.agent-dialogue__content--common__input__content,.app-search-bar",
      file: 'input[data-new-input-control="file-input"],input[data-testid="upload-file-input"],input[data-new-input-control="local-file"]',
      trigger:
        'button[data-new-input-control="add-tools-trigger"],button[data-new-input-control="upload-file"],button[aria-label="上传文件"],button[aria-label="Upload file" i]',
      local: '[data-new-input-control="upload-file"],[data-testid="upload-documents"]',
      send: '#yuanbao-send-btn,[data-new-input-control="send"] [aria-label="Send" i],button[aria-label="发送"]',
    },
  ],
  [
    "ChatGLM",
    {
      editor:
        ".chat-sender .input-area textarea.el-textarea__inner,.chat-sender textarea,.chat-footer .chat-textarea textarea,.chat-sender [role=textbox][contenteditable=true]",
      shell: ".chat-sender,.input-box-wrapper,.chat-footer,.general-home__composer",
      file: ".upload-attachment-picker input.file-input,.upload-attachment-picker input[type=file],.chat-sender input.file-input",
      trigger:
        'button.tool-icon-button--add-menu,button[aria-label="上传文件"],button[aria-label="添加附件"],button[aria-label="添加"],button[aria-label="Add attachment" i]',
      local: '[data-testid="upload-file"]',
      send: 'button.send-button,.enter-icon-container,button[aria-label="发送"],button[aria-label="Send" i]',
    },
  ],
  [
    "DeepSeek",
    {
      editor: 'textarea#chat-input,textarea[data-testid="chat-input"]',
      shell: '[data-testid="chat-composer"],.ds-chat-input,form',
      file: 'input[type=file][data-testid="file-input"],input[type=file][data-testid="file-upload"]',
      trigger:
        'button[aria-label="上传文件"],button[aria-label="Attach files" i],button[aria-label="Upload files" i]',
      local: '[data-testid="upload-file"]',
      send: '[data-testid="send-button"],[role=button][aria-label="发送"],[role=button][aria-label="Send" i]',
    },
  ],
]);

export function documentSite(id) {
  return sites.get(id);
}

export function knownDocumentShell(editor) {
  for (const site of sites.values()) {
    if (!editor.matches(site.editor)) continue;
    const shell = documentShell(editor, site);
    if (shell) return shell;
  }
  return null;
}

export function documentShell(editor, site) {
  if (!site) return null;
  if (site === sites.get("Gemini")) {
    // 窄屏时发送按钮与附件预览可能与 .text-input-field 平级。
    const area =
      editor.closest("input-area-v2,input-area") ??
      editor.closest(".input-area-container,.input-area");
    if (area) return area;
  }
  // 元宝桌面版和窄栏版可能把文件行渲染在输入卡片旁的辅助区域。
  if (site.localMenu && editor.closest("#searchbar-editor"))
    return editor.closest("#searchbar-editor");
  const shell = editor.closest(site.shell);
  if (!shell) return null;
  // Gemini 的附件预览区和工具栏有时与文本容器平级，ChatGPT 也会把文件控件挂在外层 form。
  return shell.closest("input-area-v2,.input-area-container,.chat-sender,form") ?? shell;
}

export function documentSendButton(editor, site) {
  if (site === sites.get("Gemini")) return geminiSendTarget(editor).button;
  const shell = documentShell(editor, site);
  if (!shell) return null;
  const matches = [...shell.querySelectorAll(site.send)].filter(
    (node) =>
      isVisible(node) &&
      !node.matches(".send-button--stop,.stop-button,[data-generating=true],[data-action=stop]") &&
      !node.closest(
        "nav,aside,article,[role=menu],[data-file-name],[data-message-author-role],.file-preview,.upload-card,.upload-list",
      ) &&
      !/stop|cancel|remove|delete|voice|record|停止|取消|删除|移除|语音|麦克风|验证码|登录|新建|清空|中止|削除|중지|detener|arrêter|abbrechen|interromper|остановить/i.test(
        [
          node.getAttribute("aria-label"),
          node.getAttribute("data-testid"),
          node.title,
          node.innerText,
        ].join(" "),
      ),
  );
  const controls = matches.filter(
    (node) => !matches.some((parent) => parent !== node && parent.contains(node)),
  );
  return controls.length === 1 ? controls[0] : null;
}

// Gemini 切换布局时会短时间保留两份工具栏。只允许当前编辑器所属的可操作发送按钮。
// 语音、文件操作、停止生成、隐藏副本均不能作为提交目标。
export function geminiSendTarget(editor) {
  const site = sites.get("Gemini");
  const root = documentShell(editor, site) ?? editor.closest("rich-textarea")?.parentElement;
  if (!root) return { button: null, blocked: false };
  const field = editor.closest(".text-input-field");
  const choices = [];
  let blocked = false;
  for (const button of root.querySelectorAll('button,[role="button"],.send-button.submit')) {
    if (button.matches(".send-button.submit") && button.querySelector("button,[role=button]"))
      continue;
    if (
      !isVisible(button) ||
      button.closest(
        '[hidden],[inert],[aria-hidden="true"],[role="menu"],[role=dialog],nav,aside,article,model-response,user-query,message-actions,file-preview,.file-preview,.hidden-uploader,[data-attachment],.ql-editor',
      )
    )
      continue;
    const owner = button.closest(".text-input-field");
    if (owner && field && owner !== field) continue;
    const labels = [
      button.getAttribute("aria-label"),
      button.title,
      button.getAttribute("mattooltip"),
      button.textContent,
    ]
      .filter(Boolean)
      .map(normalizeText);
    const descriptor = [
      ...labels,
      button.getAttribute("data-test-id"),
      button.getAttribute("data-testid"),
      button.className,
    ].join(" ");
    if (
      /stop(?:[-_ ]|$)|停止生成|cancel generation|中止生成|取消生成|停止回答|停止回复|停止回應/i.test(
        descriptor,
      )
    ) {
      blocked = true;
      continue;
    }
    if (
      /voice|\bmic(?:rophone)?\b|record|attach|upload|remove|feedback|share|delete|cancel|speech|dictat|语音|音频|麦克风|录音|上传|反馈|分享|删除|取消|话筒|停止|移除/i.test(
        descriptor,
      )
    )
      continue;
    const icon = button.querySelector("mat-icon,[data-mat-icon-name],[fonticon]");
    const glyph =
      icon?.getAttribute("data-mat-icon-name") ||
      icon?.getAttribute("fonticon") ||
      icon?.textContent?.trim();
    if (glyph === "stop") blocked = true;
    if (glyph && /^(?:mic|stop|cancel|close|delete|share|volume_up|graphic_eq)$/i.test(glyph))
      continue;
    if (
      !button.matches(site.send) &&
      !labels.some((label) =>
        /^(?:发送(?:消息|提示|提示词|请求|提问)?|送出|傳送(?:訊息)?|提交(?:提示|问题)?|send(?: message| prompt| request)?|submit(?: prompt)?|送信|보내기|senden|envoyer|enviar)(?:\s*[(（].*[)）])?$/i.test(
          label,
        ),
      ) &&
      !(
        button.closest(".send-button-container,.send-button-wrapper") &&
        /^(send|arrow_upward|arrow_upward_alt)$/i.test(glyph)
      )
    )
      continue;
    const rect = button.getBoundingClientRect();
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight)
      continue;
    choices.push(button);
  }
  const available = choices.filter(
    (button) =>
      !isDisabled(button) &&
      !button.closest(
        "[aria-disabled=true],[aria-busy=true],.send-button-container.disabled,.send-button-container.loading",
      ),
  );
  const ambiguous = available.length > 1;
  return {
    button: !blocked && available.length === 1 ? available[0] : null,
    candidate: !blocked && choices.length === 1 ? choices[0] : null,
    disabled: choices.length > 0 && !available.length,
    ambiguous,
    blocked,
  };
}

export function checkDocumentAccess(editor, site, { afterUpload = false } = {}) {
  if (!site) return;
  const shell = documentShell(editor, site);
  if (
    site === sites.get("ChatGLM") &&
    [
      ...document.querySelectorAll("button.general-home__login-button,button.topbar-login-button"),
    ].some(isVisible)
  ) {
    throw new OperationError("Sign in to ChatGLM before uploading documents", "login");
  }
  if (
    site === sites.get("HunYuan") &&
    [...document.querySelectorAll(".hyc-login__close")].some(isVisible)
  ) {
    throw new OperationError("Sign in to Yuanbao before uploading documents", "login");
  }
  if (!shell) return;
  if (
    [
      ...shell.querySelectorAll(
        '.send-button--stop,[data-testid="stop-button"],[data-action="stop-generation"],button[aria-label^="Stop generating" i],button[aria-label^="停止生成"]',
      ),
    ].some(isVisible)
  ) {
    throw new OperationError("The previous response is still generating", "button_disabled");
  }
  if (site !== sites.get("Gemini")) return;
  // 已挂好文件时，“上传文件”入口可能因数量限制被禁用，不能将其误判成登录失效。
  if (afterUpload && !shell.querySelector('[data-test-id="sign-out-banner"]')) return;
  const local = [...shell.querySelectorAll('[data-test-id="local-images-files-uploader-button"]')];
  if (
    local.length &&
    local.every((button) => button.disabled || button.getAttribute("aria-disabled") === "true")
  ) {
    throw new OperationError("Local file uploads are disabled in this chat", "login");
  }
}

const LOCAL_UPLOAD =
  /^(?:(?:上传|添加|选择)(?:本地)?(?:文件|文档|图片和文件|文件和图片|图片或文件|照片和文件|文件或图片)|从(?:本地|电脑)(?:上传|选择)(?:文件|文档)?|(?:upload|attach|add) (?:local )?(?:files?|documents?|photos? (?:and|&) files?|images? (?:and|&) files?)(?: from (?:this )?(?:computer|device))?)$/i;
const LOCALIZED_UPLOAD =
  /^(?:本地文件|本地文档|本地檔案|上傳檔案|本機檔案|上傳文件|local (?:files?|documents?)|upload from computer|ファイルをアップロード|ファイルを追加|파일 업로드|Dateien hochladen|Subir archivos|Importer des fichiers|Carregar arquivos|Загрузить файлы)$/i;
const MENU =
  "[role=menu],[role=listbox],.mat-mdc-menu-panel,[data-radix-menu-content],.sender-add-menu,.chat-sender-add-popover";
const MENU_ITEM = "button,[role=menuitem],[role=option]";

// 只打开编辑器所属的附件入口。菜单可能通过 Portal 挂在 body 下面，屏幕共享、云盘和照片入口不能代替文件。
export async function mountDocumentInput(editor, site, resolve, signal, click) {
  const shell = documentShell(editor, site);
  if (!shell) return null;
  const triggers = [...shell.querySelectorAll(site.trigger)].filter(
    (node) => isVisible(node) && !isDisabled(node) && !(node.form && node.type === "submit"),
  );
  if (triggers.length !== 1) return null;
  const trigger = triggers[0];
  const opened = trigger.getAttribute("aria-expanded") === "true";
  const before = new Set([...document.querySelectorAll(MENU)].filter(isVisible));
  let requested;
  let choseLocal = false;
  let beforeLocal;
  const capture = (event) => {
    if (
      !event.isTrusted &&
      event.target instanceof HTMLInputElement &&
      event.target.type === "file"
    ) {
      requested = event.target;
    }
  };
  const inspect = () => {
    const login = document.querySelector(".hyc-login__close,[role=dialog] input[type=password]");
    if (login && isVisible(login)) return { login: true };
    // 打开菜单时会先挂载图片控件。只在选择“本地文件”之后再查找文档控件。
    const match =
      !site.localMenu || choseLocal || requested ? resolve(requested, beforeLocal) : null;
    if (match) return { match };
    const menus = [...document.querySelectorAll(MENU)].filter(
      (menu) =>
        isVisible(menu) &&
        ((!before.has(menu) && !opened) ||
          (site.localMenu &&
            opened &&
            (shell.contains(menu) || menu.hasAttribute("data-prevent-quill-blur"))) ||
          (trigger.id && menu.getAttribute("aria-labelledby") === trigger.id) ||
          (menu.id && menu.id === trigger.getAttribute("aria-controls"))),
    );
    const choices = new Set();
    for (const menu of menus) {
      for (const item of menu.querySelectorAll(MENU_ITEM)) {
        if (!isVisible(item) || (item.form && item.type === "submit")) continue;
        const labels = [item.getAttribute("aria-label"), item.title, item.innerText?.split("\n")[0]]
          .filter(Boolean)
          .map(normalizeText);
        if (
          labels.some((label) =>
            /drive|云盘|云文档|腾讯文档|微信|共享屏幕|截屏|相机|camera|照片库|upload image$|上传图片$/i.test(
              label,
            ),
          )
        )
          continue;
        if (
          item.matches(site.local) ||
          labels.some((label) => LOCAL_UPLOAD.test(label) || LOCALIZED_UPLOAD.test(label))
        ) {
          if (isDisabled(item) || item.hasAttribute("data-disabled")) return { disabled: true };
          choices.add(item);
        }
      }
    }
    return choices.size === 1 ? { item: [...choices][0] } : null;
  };
  // 菜单可能复用预先挂在 body 下的无名 input。记录本次选中控件，不根据全页顺序猜测。
  window.addEventListener("click", capture, true);
  try {
    throwIfAborted(signal);
    if (!opened) click(trigger);
    let found = await waitFor(inspect, { timeout: 1500, signal });
    throwIfAborted(signal);
    if (found?.item) {
      choseLocal = true;
      requested = undefined;
      beforeLocal = new Set(document.querySelectorAll("input[type=file]"));
      found.item.click();
      found = await waitFor(
        () => {
          const result = inspect();
          return result?.match || result?.login ? result : null;
        },
        { timeout: site.localMenu ? 4000 : 2200, signal },
      );
      throwIfAborted(signal);
    }
    if (found?.login) throw new OperationError("Sign in to attach a document", "login");
    if (found?.disabled) throw new OperationError("Document upload unavailable", "upload_rejected");
    return found?.match ?? null;
  } finally {
    window.removeEventListener("click", capture, true);
  }
}
