import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

// 两种浏览器使用不同的后台入口声明。同步核对脚本注册路径和网页可加载的资源。
export async function verifyExtension(folder) {
  const read = (file) => readFile(join(folder, file), "utf8");
  const manifest = JSON.parse(await read("manifest.json"));
  const entry = manifest.background.service_worker ?? manifest.background.scripts[0];
  const resources = manifest.web_accessible_resources.flatMap(({ resources }) => resources);
  const files = new Set([
    entry,
    "chatHub.html",
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...(manifest.content_scripts ?? []).flatMap(({ js }) => js),
    ...resources,
    "content/load-page-agent.js",
    "content/load-login-page.js",
  ]);
  const html = await read("chatHub.html");
  assert.ok(html.includes("<title>AI评审团</title>"), "扩展页面标题不一致");
  for (const [, path] of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) files.add(path);
  for (const file of files) await access(join(folder, file));
  for (const name of ["page-agent", "login-page"]) {
    const loader = await read("content/load-" + name + ".js");
    const target = "content/" + name + ".js";
    assert.ok(resources.includes(target) && loader.includes(target), target);
  }
  for (const lang of ["en", "zh_CN", "zh_TW", "fr", "es", "ru", "pt_BR", "de", "ja", "ko"]) {
    const messages = JSON.parse(await read("_locales/" + lang + "/messages.json"));
    assert.equal(messages.extension_name.message, "AI评审团", lang);
    assert.ok(messages.extension_description.message?.trim(), lang);
  }
}
