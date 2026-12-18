import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access, readdir } from "node:fs/promises";

import { parseLaunchRequest } from "../src/ui/runtime/launch.js";
import { createLaunchLink } from "../src/ui/workspace/links.js";
import { resolveLaunchPlatforms } from "../src/shared/launch.js";
import { selectActiveChats } from "../src/ui/stores/layout-helpers.js";
import { calculateColumnWidths } from "../src/shared/workspace/widths.js";
import { createHubTasks } from "../src/ui/stores/tasks.js";
import { getPlatformLogo } from "../src/ui/platforms/logos.js";
import { validatePlatformConfig } from "../src/shared/config/validation.js";
import { BUILTIN_CONFIG } from "../src/shared/config/builtin.js";
import { RUNTIME_INFO } from "../src/shared/version.js";
import { createAnalyticsClient } from "../src/shared/analytics/client.js";
import { zoomTargets, normalizeZoom, nextZoom } from "../src/ui/workspace/zoom.js";

test("扩展、页面、各语言和依赖锁文件使用同一名称与版本", async () => {
  const json = async (file) => JSON.parse(await readFile(file, "utf8"));
  const pkg = await json("package.json");
  const lock = await json("package-lock.json");
  const manifest = await json("src/manifest.json");
  for (const metadata of [pkg, lock, lock.packages[""]]) {
    assert.equal(metadata.name, "ai-council");
    assert.equal(metadata.version, manifest.version);
  }
  assert.equal(manifest.name, "__MSG_extension_name__");
  assert.match(await readFile("public/chatHub.html", "utf8"), /<title>AI评审团<\/title>/);
  for (const entry of await readdir("public/_locales", { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const locale = await json(`public/_locales/${entry.name}/messages.json`);
    const ui = await json(`src/ui/i18n/messages/${entry.name.replace("_", "-")}.json`);
    assert.equal(locale.extension_name.message, "AI评审团");
    assert.equal(ui.translation["header.extensionName"], "AI评审团");
    assert.ok(locale.extension_description.message.length <= 132);
  }
});

test("扩展版本、配置及平台图标保持一致", async () => {
  const metadata = JSON.parse(await readFile("src/manifest.json"));
  assert.equal(metadata.version, RUNTIME_INFO.appVersion);
  validatePlatformConfig(BUILTIN_CONFIG, RUNTIME_INFO.configRuntimeVersion);
  for (const { id } of BUILTIN_CONFIG.chatApps) {
    for (const dark of [false, true]) {
      const logo = getPlatformLogo(id, dark);
      assert.ok(logo, id);
      await access("public" + logo);
    }
  }
});

test("调用链接正确处理中文、特殊字符、重复平台及手动发送", () => {
  const query = "中文 / &=+% 雪";
  const link = createLaunchLink("chrome-extension://dev/chatHub.html?entry=install#top", [
    ["ChatGPT", "DeepSeek"],
    ["ChatGPT"],
  ]);
  const url = new URL(link.replace("{query}", encodeURIComponent(query)));
  assert.deepEqual(parseLaunchRequest(url.search), {
    autoSend: true,
    query,
    platforms: ["ChatGPT", "DeepSeek"],
  });
  assert.deepEqual(parseLaunchRequest("?query=test"), { query: "test", autoSend: false });
  assert.equal(parseLaunchRequest("?entry=install"), null);
  assert.deepEqual(resolveLaunchPlatforms(["chatgpt", "DeepSeek"], BUILTIN_CONFIG.chatApps), [
    "ChatGPT",
    "DeepSeek",
  ]);
  assert.throws(() => parseLaunchRequest("?send=1&query=+"));
  assert.throws(() => parseLaunchRequest("?send=2"));
  assert.throws(() => createLaunchLink(url, [["id,with,comma"]]));
});

test("缩窄时按列宽下限分配，移除当前标签优先选择左边标签", () => {
  assert.deepEqual(calculateColumnWidths([1, 1, 1], 600).widths, [200, 200, 200]);
  const widths = calculateColumnWidths([0.01, 4, 1], 1200).widths;
  assert.ok(widths.every((n) => n >= 260));
  assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - 1200) < 1e-6);
  const groups = (...ids) => [{ groupId: "g", chats: ids.map((instanceId) => ({ instanceId })) }];
  const layout = { groups: groups("a", "b", "c"), activeChats: { g: "b" } };
  assert.deepEqual(selectActiveChats(layout, groups("a", "c")), { g: "a" });
  assert.deepEqual(selectActiveChats(layout, groups("a", "c"), { g: "c" }), { g: "c" });
});

test("截图会阻塞布局操作，发送只影响整体忙碌状态", async () => {
  const tasks = createHubTasks();
  const endSend = tasks.begin("send"),
    endCapture = tasks.begin("capture");
  const layoutIdle = tasks.waitForLayoutIdle();
  assert.equal(tasks.isLayoutBusy(), true);
  endCapture();
  await layoutIdle;
  assert.equal(tasks.isBusy(), true);
  endSend();
  await tasks.waitForIdle();
  assert.equal(tasks.isBusy(), false);
});

test("缩放有上下限，同一平台各标签可单独调整，重载不丢失比例", () => {
  const groups = [
    {
      chats: [
        { appId: "A", instanceId: "1" },
        { appId: "B", instanceId: "2" },
      ],
    },
    { chats: [{ appId: "A", instanceId: "3" }] },
  ];
  const pref = nextZoom(undefined, "all", 80);
  const targets = zoomTargets(groups, pref);
  const custom = nextZoom(pref, targets[2].key, 65);
  assert.deepEqual(
    zoomTargets(groups, custom).map((item) => item.value),
    [80, 80, 65],
  );
  groups[1].chats[0].instanceId = "4";
  assert.equal(zoomTargets(groups, custom)[2].value, 65);
  assert.equal(normalizeZoom(20), 50);
  assert.equal(normalizeZoom(180), 150);
  assert.equal(normalizeZoom(NaN), 100);
});
test("统一比例和还原清除各自的覆盖值", () => {
  const individual = nextZoom({ base: 100 }, "A", 85);
  assert.deepEqual(nextZoom(individual, "all", 75), { base: 75, overrides: {} });
  assert.deepEqual(nextZoom(individual, "A", 100), { base: 100, overrides: {} });
  assert.deepEqual(nextZoom(individual, "all", 100), { base: 100, overrides: {} });
});
test("未配置统计服务时不创建统计身份或发起传输", async () => {
  let reads = 0;
  const client = createAnalyticsClient({
    storage: {
      get: async () => {
        reads++;
      },
    },
  });
  await client.fireEvent("local_test");
  assert.equal(reads, 0);
});
