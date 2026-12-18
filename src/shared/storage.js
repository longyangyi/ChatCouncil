// 保留各存储区的异步接口。watch 返回移除当前监听的函数。

function createStorageArea(area) {
  return {
    async get(key) {
      return (await chrome.storage[area].get(key))[key];
    },
    async set(key, value) {
      await chrome.storage[area].set({
        [key]: value,
      });
    },
    async remove(key) {
      await chrome.storage[area].remove(key);
    },
    watch(key, callback) {
      const listener = (changes, areaName) => {
        if (areaName === area && Object.hasOwn(changes, key)) {
          callback(changes[key].newValue);
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    },
  };
}
export const localStore = createStorageArea(`local`);
export const sessionStore = createStorageArea(`session`);
export const syncStore = createStorageArea(`sync`);
