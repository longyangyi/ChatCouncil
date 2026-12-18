// DOM 变化和定时轮询共用一次完成回调，页面关闭或请求取消时一起清理。

function waitFor(probe, { timeout, interval = 100, signal }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let done = false;
    let animationId = 0;
    let intervalId = 0;
    let observer = null;
    const finish = (result) => {
      if (!done) {
        done = true;
        window.clearInterval(intervalId);
        window.cancelAnimationFrame(animationId);
        observer?.disconnect();
        signal?.removeEventListener("abort", abort);
        resolve(result);
      }
    };
    const abort = () => finish(null);
    const check = () => {
      if (done) {
        return;
      }
      let result;
      try {
        result = probe();
      } catch {
        result = null;
      }
      if (result) {
        finish(result);
      } else {
        if (Date.now() - startedAt >= timeout) {
          finish(null);
        }
      }
    };
    const schedule = () => {
      animationId ||= window.requestAnimationFrame(() => {
        animationId = 0;
        check();
      });
    };
    if (signal?.aborted) {
      finish(null);
    } else {
      signal?.addEventListener("abort", abort, {
        once: true,
      });
      try {
        observer = new MutationObserver(schedule);
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
      } catch {
        observer = null;
      }
      intervalId = window.setInterval(check, interval);
      check();
    }
  });
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw new DOMException("Page agent was disposed", "AbortError");
  }
}

function withAbort(task, signal) {
  return signal
    ? signal.aborted
      ? Promise.reject(new DOMException("Page agent was disposed", "AbortError"))
      : new Promise((resolve, reject) => {
          const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(new DOMException("Page agent was disposed", "AbortError"));
          };
          signal.addEventListener("abort", onAbort, {
            once: true,
          });
          task.then(
            (result) => {
              signal.removeEventListener("abort", onAbort);
              resolve(result);
            },
            (error) => {
              signal.removeEventListener("abort", onAbort);
              reject(error);
            },
          );
        })
    : task;
}

function delay(ms, signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new DOMException("Page agent was disposed", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, {
      once: true,
    });
  });
}

export { waitFor, throwIfAborted, withAbort, delay };
