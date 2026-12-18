// 平台配置、应用信息接口。获取到配置后先校验版本与结构。
import { STORAGE_KEYS } from "./core.js";
import { validatePlatformConfig } from "./config/validation.js";

export function createApiClient({ storage, baseUrl, configRuntimeVersion, fetch: fetchOverride }) {
  const get = storage.get.bind(storage);
  const endpoint = baseUrl;
  const send = fetchOverride ?? ((...args) => globalThis.fetch(...args));
  async function request(path, method, body, signal) {
    const clientId = await get(STORAGE_KEYS.clientId);
    const response = await send(`${endpoint}${path}`, {
      method,
      signal: signal ?? AbortSignal.timeout(30000),
      headers: {
        ...(clientId
          ? {
              "X-Request-ID": clientId,
            }
          : {}),
        "content-type": `application/json`,
      },
      ...(body
        ? {
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (!response.ok) throw Error(`HTTP ${response.status}: ${response.statusText}`);
    const result = await response.json();
    if (result.status !== `success`) throw Error(result.message || `Request failed`);
    return result.data;
  }
  function getAppInfo() {
    return request(`/v2/app/info`, `GET`);
  }
  async function getConfigData() {
    const config = await request(`/v2/app/config`, `GET`);
    validatePlatformConfig(config, configRuntimeVersion);
    return config;
  }
  return {
    request,
    getAppInfo,
    getConfigData,
  };
}
