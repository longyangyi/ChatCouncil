// 保留原版 iframe 的 Cookie 兼容处理。智谱会话变更时中止写入，并请求父页面确认。

function crossSiteCookie(value) {
  return [
    ...value
      .split(";")
      .filter(
        (attribute, index) => index === 0 || !/^\s*(samesite|secure)\s*(=|$)/i.test(attribute),
      ),
    " SameSite=None",
    " Secure",
  ].join(";");
}

const SESSION_KEYS = ["chatglm_token", "chatglm_refresh_token"];
const isSessionKey = (key) => SESSION_KEYS.includes(key);

function createSessionGuard(readCookies, callbacks) {
  function snapshot(cookies = readCookies()) {
    const fields = cookies.split(";").map((field) => field.trimStart());
    return SESSION_KEYS.map((name) => {
      const matches = fields.filter((field) => field.startsWith(name + "="));
      return matches.length > 1 ? null : matches.at(0)?.slice(name.length + 1);
    });
  }
  const previous = snapshot();
  let lost = false;
  let cleared = false;
  let pending;
  function observe(cookies) {
    snapshot(cookies).forEach((value, index) => {
      if (value === undefined) {
        previous[index] = undefined;
      }
    });
  }
  function fail() {
    if (!lost) {
      lost = true;
      previous.fill(undefined);
      callbacks.sessionLost();
    }
    throw new DOMException("Session changed. Reload the panel.", "InvalidStateError");
  }
  function updateKey(index, value, apply) {
    const current = snapshot();
    if (
      lost ||
      current.some((item, key) => item === null || (item !== undefined && item !== previous[key]))
    ) {
      return fail();
    }
    function verify() {
      const actual = snapshot()[index];
      if (actual !== value && (actual !== undefined || value !== "")) {
        return fail();
      }
      cleared = actual === undefined && current[index] !== undefined;
      previous[index] = actual;
    }
    function commit() {
      const result = apply();
      if (result) {
        return result.then(verify, fail);
      }
      verify();
    }
    if (
      current.every((item) => item !== undefined) ||
      (cleared && !value && current[index] !== undefined)
    ) {
      return commit();
    }
    const missing =
      current[0] === undefined ? (current[1] === undefined ? "both" : "access") : "refresh";
    return callbacks
      .confirmExpiry(missing)
      .then(
        (confirmed) =>
          confirmed !== true || lost || snapshot().some((item, key) => item !== current[key])
            ? fail()
            : commit(),
        fail,
      );
  }
  async function update(name, value, apply) {
    const index = SESSION_KEYS.indexOf(name);
    if (index === -1) {
      return apply();
    }
    const run = () => updateKey(index, value, apply);
    const task = pending ? pending.then(run) : run();
    if (!task) {
      return;
    }
    const settled = task.then(clear, clear);
    function clear() {
      if (pending === settled) {
        pending = undefined;
      }
    }
    pending = settled;
    return task;
  }
  return {
    observe,
    update,
  };
}

function installCookieAdapter(callbacks) {
  if (location.protocol !== "https:") {
    return;
  }
  const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  const { get: getCookie, set: setCookie } = descriptor ?? {};
  const guard =
    location.origin === "https://chatglm.cn"
      ? createSessionGuard(() => getCookie?.call(document) ?? "", callbacks)
      : undefined;
  if (getCookie && setCookie) {
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      enumerable: descriptor.enumerable,
      get: guard
        ? function () {
            const cookies = getCookie.call(this);
            guard.observe(cookies);
            return cookies;
          }
        : getCookie,
      set(value) {
        const apply = () =>
          setCookie.call(this, typeof value == "string" ? crossSiteCookie(value) : value);
        if (!guard || typeof value != "string") {
          return apply();
        }
        const entry = value.split(";", 1)[0];
        const separator = entry.indexOf("=");
        const name = entry.slice(0, separator).trim();
        if (separator < 0 || !isSessionKey(name)) {
          return apply();
        }
        guard.update(name, entry.slice(separator + 1).trim(), apply).catch(() => {});
      },
    });
  }
  const store = window.cookieStore;
  if (store && typeof store.set == "function") {
    const setCookieStore = store.set.bind(store);
    store.set = (key, value) => {
      const options =
        typeof key == "string"
          ? {
              name: key,
              value,
            }
          : {
              ...key,
            };
      const apply = () =>
        setCookieStore({
          ...options,
          sameSite: "none",
        });
      return guard ? guard.update(options.name, options.value, apply) : apply();
    };
    if (guard && typeof store.delete == "function") {
      const deleteCookie = store.delete.bind(store);
      store.delete = (key) => {
        const options =
          typeof key == "string"
            ? {
                name: key,
              }
            : {
                ...key,
              };
        return isSessionKey(options.name)
          ? guard.update(options.name, undefined, () =>
              setCookieStore({
                ...options,
                value: "",
                expires: 0,
                sameSite: "none",
              }),
            )
          : deleteCookie(options);
      };
    }
  }
}

export { installCookieAdapter };
