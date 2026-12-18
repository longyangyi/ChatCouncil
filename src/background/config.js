import { BUILTIN_CONFIG } from "../shared/config/builtin.js";
import { createConfigStore } from "../shared/config/store.js";
import { RUNTIME_INFO } from "../shared/version.js";

// 后台和界面使用随扩展安装的同一份平台定义，用户的布局、对话与链接仍由本地存储管理。
export const configStore = createConfigStore({
  builtin: BUILTIN_CONFIG,
  configRuntimeVersion: RUNTIME_INFO.configRuntimeVersion,
});
