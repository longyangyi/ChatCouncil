// 登录提示、站点登录状态准备及请求去重。传给 executeScript 的函数必须能独立执行。
const LOGIN_GATE_TYPES = [`login`, `verification`];
export const isLoginGate = (type) => LOGIN_GATE_TYPES.includes(type);
export const VERIFICATION_SELECTOR = [
  `script[src*=".awswaf.com/"]`,
  `#challenge-container`,
  `script[src*="challenges.cloudflare.com"]`,
  `#challenge-form`,
  `#cf-challenge-running`,
].join(`, `);
export const LOGIN_ORIGINS = [
  {
    origin: `https://auth.openai.com`,
  },
  {
    origin: `https://auth0.openai.com`,
  },
  {
    origin: `https://accounts.google.com`,
  },
  {
    origin: `https://login.microsoftonline.com`,
  },
  {
    origin: `https://login.live.com`,
  },
  {
    origin: `https://appleid.apple.com`,
  },
];

export function isLoginOrigin(origin) {
  return LOGIN_ORIGINS.some((site) => site.origin === origin);
}
const LOGIN_PATH_PATTERN =
  /(^|\/)(log[-_]?in|sign[-_]?in|sign[-_]?up|auth|oauth|passport|register)(\/|$|\.|-|_)/i;

export function isLoginPath(pathname) {
  return LOGIN_PATH_PATTERN.test(pathname);
}
const LOGIN_LABELS = new Set(
  `log in.login.sign in.signin.sign up.log in or sign up.sign in or sign up.sign up or log in.log in to continue.sign in to continue.continue with google.continue with apple.continue with microsoft.continue with email.continue with phone.sign in with google.sign in with apple.log in with google.登录.登入.登錄.注册.註冊.登录/注册.登录 / 注册.注册/登录.登录注册.立即登录.去登录.登录后使用.手机号登录.验证码登录.密码登录.扫码登录.微信登录.ログイン.サインイン.新規登録.로그인.회원가입.anmelden.einloggen.registrieren.se connecter.connexion.s'inscrire.iniciar sesión.registrarse.entrar.iniciar sessão.fazer login.inscrever-se.cadastre-se.войти.вход.регистрация.تسجيل الدخول.إنشاء حساب`.split(
    `.`,
  ),
);

export function isLoginLabel(text) {
  const normalized = text.replace(/\s+/g, ` `).trim().toLowerCase();
  return normalized.length > 0 && normalized.length <= 40 && LOGIN_LABELS.has(normalized);
}
const SITE_LOGIN_URLS = {
  ChatGLM: `https://chatglm.cn/`,
};
const SITE_LOGIN_TIMEOUT_MS = 4000;
const PREPARE_SITE_LOGIN = `prepareSiteLogin`;
const CONFIRM_CHATGLM_EXPIRY = `confirmChatGLMExpiry`;

function isExpiryKind(missing) {
  return missing === `access` || missing === `refresh` || missing === `both`;
}

export async function confirmChatGLMExpiry(missing) {
  return isExpiryKind(missing)
    ? (await chrome.runtime.sendMessage({
        action: CONFIRM_CHATGLM_EXPIRY,
        missing,
      })) === true
    : false;
}

function isSupportedLoginSite(site) {
  return site === `ChatGLM`;
}

export function resolveLoginSite(platform, target) {
  const id = platform.id;
  if (
    isSupportedLoginSite(id) &&
    platform.url === SITE_LOGIN_URLS[id] &&
    URL.canParse(target) &&
    new URL(target).origin === new URL(SITE_LOGIN_URLS[id]).origin
  )
    return id;
}
export const LOGIN_CHECK_QUERY = `?sch-login-check`;

export function handleSiteLoginProbe(parentOrigin) {
  if (location.search !== `?sch-login-check` || window === top) return false;
  const site = Object.keys(SITE_LOGIN_URLS).find(
    (id) => SITE_LOGIN_URLS[id] === location.origin + location.pathname,
  );
  if (!site || (location.ancestorOrigins && location.ancestorOrigins[0] !== parentOrigin))
    return false;
  const respond = (result) =>
    parent.postMessage(
      {
        action: `siteLoginProbe`,
        result,
      },
      parentOrigin,
    );
  checkSiteLogin(site, location.hash === `#root`, null, true).then(respond, () => respond(false));
  return true;
}

function probeLoginInFrame(site, rootOnly, signal) {
  return new Promise((resolve) => {
    const frame = document.createElement(`iframe`);
    frame.hidden = true;
    frame.sandbox.add(`allow-same-origin`);
    frame.src = SITE_LOGIN_URLS[site] + LOGIN_CHECK_QUERY + (rootOnly ? `#root` : ``);
    const origin = new URL(frame.src).origin;
    const finish = (result) => {
      window.removeEventListener(`message`, onMessage);
      signal.removeEventListener(`abort`, onAbort);
      frame.remove();
      resolve(result);
    };
    const onAbort = () => finish(false);
    const onMessage = (event) => {
      if (
        event.source !== frame.contentWindow ||
        event.origin !== origin ||
        event.data?.action !== `siteLoginProbe`
      )
        return;
      const result = event.data.result;
      finish(result === `missing` ? result : result === true);
    };
    signal.addEventListener(`abort`, onAbort, {
      once: true,
    });
    window.addEventListener(`message`, onMessage);
    document.body.append(frame);
  });
}

export async function prepareSiteLogin(site, options) {
  const controller = new AbortController();
  let timer;
  try {
    const existingOnly = `existingOnly` in options;
    const rootOnly = false;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), SITE_LOGIN_TIMEOUT_MS);
    });
    const request = {
      action: PREPARE_SITE_LOGIN,
      site,
      existingOnly,
      rootOnly,
    };
    const result = await Promise.race([chrome.runtime.sendMessage(request), timeout]);
    if (result !== `probe` || existingOnly) return result === true;
    const signal = options.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    if (signal.aborted) return false;
    const probe = await Promise.race([probeLoginInFrame(site, rootOnly, signal), timeout]);
    return probe !== `missing` || signal.aborted
      ? probe === true
      : (await Promise.race([
          chrome.runtime.sendMessage({
            ...request,
            allowCreate: true,
          }),
          timeout,
        ])) === true;
  } catch {
    return false;
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
}

async function checkSiteLogin(site, rootOnly, missing, probe = false) {
  if (!window.cookieStore || (probe ? window === top : window !== top)) return false;
  const origin = location.origin;
  const { host, names } = {
    ChatGLM: {
      host: `https://chatglm.cn`,
      names: [`chatglm_token`, `chatglm_refresh_token`],
    },
  }[site];
  if (origin !== host) return false;
  function validateCookie(name, matches) {
    const cookie = matches[0];
    if (
      matches.length === 1 &&
      !cookie.partitioned &&
      cookie.value &&
      cookie.path &&
      cookie.domain !== undefined &&
      cookie.expires !== undefined &&
      cookie.sameSite &&
      typeof cookie.secure == `boolean` &&
      (site !== `ChatGLM` ||
        (cookie.domain === null && cookie.path === `/` && cookie.partitioned === false))
    )
      return {
        ...cookie,
        name,
        value: cookie.value,
      };
  }
  const allowsFrame = (cookie) => cookie.sameSite === `none` && cookie.secure;
  if (probe || missing) {
    if (missing && site !== `ChatGLM`) return false;
    const groups = await Promise.all(names.map((name) => cookieStore.getAll(name)));
    let needsRepair = false;
    for (let [index, matches] of groups.entries()) {
      if (missing === `both` || missing === (index === 0 ? `access` : `refresh`)) {
        if (matches.length) return false;
        continue;
      }
      if (probe && matches.length === 0) {
        needsRepair = true;
        continue;
      }
      const cookie = validateCookie(names[index], matches);
      if (!cookie) return false;
      if (!allowsFrame(cookie)) {
        if (!probe) return false;
        needsRepair = true;
      }
    }
    return !needsRepair || `missing`;
  }
  const readCookie = async (name) => validateCookie(name, await cookieStore.getAll(name));
  const cookies = await Promise.all(names.map(readCookie));
  if (cookies.some((cookie) => !cookie)) return false;
  const isSameCookie = (left, right) =>
    left.value === right.value &&
    left.domain === right.domain &&
    left.path === right.path &&
    left.expires === right.expires;
  for (let cookie of cookies) {
    if (!cookie || allowsFrame(cookie)) continue;
    const current = await readCookie(cookie.name);
    if (!current || !isSameCookie(cookie, current)) return false;
    if (!allowsFrame(current)) {
      await cookieStore.set({
        ...current,
        sameSite: `none`,
      });
    }
  }
  return (await Promise.all(names.map(readCookie))).every(
    (cookie, index) => cookie && allowsFrame(cookie) && isSameCookie(cookies[index], cookie),
  );
}

async function waitForTabOrigin(tabId, expectedOrigin) {
  const deadline = Date.now() + SITE_LOGIN_TIMEOUT_MS;
  for (; Date.now() < deadline;) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.url && tab.url !== `about:blank` && !tab.pendingUrl)
      return new URL(tab.url).origin === expectedOrigin;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function checkLoginInTab(site, windowId, mode, rootOnly, missing = null) {
  const url = SITE_LOGIN_URLS[site];
  const origin = new URL(url).origin;
  const existingTab = (
    await chrome.tabs.query({
      windowId,
      url: origin + `/*`,
    })
  ).find((tab) => !tab.discarded && !tab.pendingUrl && tab.url?.startsWith(url));
  if (!existingTab && mode !== `repair`) return mode === `probe` && `probe`;
  const tabId = (
    existingTab ??
    (await chrome.tabs.create({
      windowId,
      url,
      active: false,
    }))
  ).id;
  if (tabId === undefined) return false;
  let activated = false;
  const onActivated = (info) => {
    if (info.tabId === tabId) {
      activated = true;
    }
  };
  if (!existingTab) {
    chrome.tabs.onActivated.addListener(onActivated);
  }
  try {
    if (!(await waitForTabOrigin(tabId, origin))) return false;
    const [execution] = await chrome.scripting.executeScript({
      target: {
        tabId,
        frameIds: [0],
      },
      injectImmediately: true,
      func: checkSiteLogin,
      args: [site, rootOnly, missing],
    });
    return execution?.result === true;
  } finally {
    if (!existingTab) {
      const currentTab = await chrome.tabs.get(tabId).catch(() => undefined);
      chrome.tabs.onActivated.removeListener(onActivated);
      if (
        currentTab &&
        !activated &&
        !currentTab.active &&
        !currentTab.pinned &&
        currentTab.windowId === windowId
      ) {
        await chrome.tabs.remove(tabId).catch(() => {});
      }
    }
  }
}

export function registerLoginHandlers() {
  const pending = new Map();
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      (message?.action !== PREPARE_SITE_LOGIN && message?.action !== CONFIRM_CHATGLM_EXPIRY) ||
      sender.id !== chrome.runtime.id ||
      sender.frameId !== 0 ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL(`chatHub.html`) ||
      sender.tab?.windowId === undefined
    )
      return;
    const { windowId } = sender.tab;
    if (message.action === CONFIRM_CHATGLM_EXPIRY) {
      if (isExpiryKind(message.missing)) {
        checkLoginInTab(`ChatGLM`, windowId, `existing`, false, message.missing).then(respond, () =>
          respond(false),
        );
        return true;
      }
      return undefined;
    }
    const { site } = message;
    if (!isSupportedLoginSite(site)) return;
    const existingOnly = site === `ChatGLM` && message.existingOnly === true;
    const rootOnly = false;
    const key = windowId + `/` + site + (rootOnly ? `/root` : ``);
    const mode = existingOnly ? `existing` : message.allowCreate === true ? `repair` : `probe`;
    const requestKey = mode === `repair` ? key : key + `/` + mode;
    let task = pending.get(key) ?? pending.get(requestKey);
    if (!task) {
      task = checkLoginInTab(site, windowId, mode, rootOnly)
        .catch(() => false)
        .finally(() => pending.delete(requestKey));
      pending.set(requestKey, task);
    }
    task.then(respond);
    return true;
  });
}
