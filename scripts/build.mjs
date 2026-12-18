import { verifyExtension } from "./verify.mjs";
import { build } from "esbuild";
import { zipSync } from "fflate";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const developing = process.argv.includes("--watch");
const packaging = process.argv.includes("--package");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const baseOptions = {
  bundle: true,
  target: ["chrome120", "firefox128"],
  platform: "browser",
  format: "esm",
  charset: "utf8",
  legalComments: "eof",
  minify: packaging,
  sourcemap: developing,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
};

// 内容脚本的加载器运行在隔离世界。MAIN 脚本不支持 import，需单独生成自执行脚本。
const agents = ["login-page", "page-agent"];
async function compile() {
  const manifest = await readJson("src/manifest.json");
  const firefox = await readJson("src/firefox.json");
  const common = { ...baseOptions, outdir: "dist/chrome" };
  const outputs = await Promise.all([
    build({
      ...common,
      entryPoints: { "ui/main": "src/ui/main.jsx", "ui/hub": "src/styles/hub.css" },
      jsx: "automatic",
      splitting: true,
      chunkNames: "ui/[name]-[hash]",
    }),
    build({
      ...common,
      entryPoints: {
        background: "src/background/index.js",
        ...Object.fromEntries(
          agents.map((name) => ["content/" + name, "src/content/" + name + ".js"]),
        ),
      },
    }),
    build({
      ...common,
      entryPoints: { "content/main-world": "src/content/main-world.js" },
      format: "iife",
    }),
  ]);

  // 编译成功后再替换旧输出，防止语法错误导致已加载的扩展目录丢失。
  await rm("dist/chrome", { recursive: true, force: true });
  await cp("public", "dist/chrome", { recursive: true });
  for (const { outputFiles } of outputs) {
    for (const { path, contents } of outputFiles) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
    }
  }
  for (const name of agents) {
    await writeFile(
      "dist/chrome/content/load-" + name + ".js",
      'import(chrome.runtime.getURL("content/' + name + '.js")).catch(console.error);\n',
    );
  }
  await rm("dist/firefox", { recursive: true, force: true });
  await cp("dist/chrome", "dist/firefox", { recursive: true });
  const firefoxManifest = {
    ...manifest,
    ...firefox,
    background: { scripts: [manifest.background.service_worker], type: "module" },
    web_accessible_resources: manifest.web_accessible_resources.map(
      ({ use_dynamic_url, ...item }) => item,
    ),
  };
  for (const [name, settings] of Object.entries({ chrome: manifest, firefox: firefoxManifest })) {
    const folder = "dist/" + name;
    await writeFile(join(folder, "manifest.json"), JSON.stringify(settings, null, 2) + "\n");
    await verifyExtension(folder);
    if (packaging) await archive(folder, name, settings.version);
  }
  console.log("构建完成  dist/chrome  dist/firefox");
}

async function archive(folder, name, version) {
  const files = {};
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  for (const file of entries
    .filter((entry) => entry.isFile())
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const path = resolve(file.parentPath, file.name);
    files[relative(folder, path).split(sep).join("/")] = await readFile(path);
  }
  await mkdir("releases", { recursive: true });
  const file = "releases/AI评审团-" + version + "-" + name + ".zip";
  await writeFile(file, zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) }));
  console.log("已打包", file);
}

if (developing) {
  let timer;
  let pending = Promise.resolve();
  const rebuild = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      pending = pending.then(compile).catch((error) => console.error(error.message));
    }, 150);
  };
  for (const folder of ["src", "public"]) watch(folder, { recursive: true }, rebuild);
  rebuild();
} else {
  await compile();
}
