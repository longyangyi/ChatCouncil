// 五站各当一次整合者，另外核对等待、补交、提前整合与切换模式。每个场景使用独立临时浏览器。
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
const cases = [
  "--winner=ChatGPT",
  "--winner=Gemini",
  "--winner=HunYuan",
  "--winner=DeepSeek",
  "--winner=ChatGLM",
  "--timeout",
  "--rank-timeout",
  "--import",
  "--retry-upload",
  "--early",
  "--partial",
  "--two",
  "--manual",
];
const path = fileURLToPath(new URL("./council-smoke.mjs", import.meta.url));
async function run() {
  while (cases.length) {
    const flag = cases.shift();
    const code = await new Promise((resolve, reject) =>
      spawn(process.execPath, [path, flag], { stdio: "inherit" })
        .once("error", reject)
        .once("close", resolve),
    );
    if (code !== 0) {
      console.error("失败场景", flag);
      process.exitCode = 1;
    }
  }
}
await Promise.all([run(), run()]);
