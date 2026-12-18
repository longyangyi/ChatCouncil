// 按文件类型和 DOM 距离在同一表单、附近元素、整个页面中依次查找附件输入框。

import { centerDistance, treeDistance, isVisible, OperationError } from "./dom.js";
import { waitFor, throwIfAborted } from "./async.js";
import { clickControl } from "./send-controls.js";
import { documentShell } from "./document-sites.js";

function listFileInputs(root = document) {
  return Array.from(root.querySelectorAll('input[type="file"]')).filter(
    (element) => element instanceof HTMLInputElement && !element.disabled,
  );
}

function acceptsFile(input, file) {
  const accept = input.accept.trim();
  if (!accept) {
    return true;
  }
  const name = file.name.toLowerCase();
  const type = (file.type ?? "").toLowerCase().split(";")[0];
  return accept
    .split(/[,，;]+/)
    .map((pattern) => pattern.trim().toLowerCase())
    .filter(Boolean)
    .some(
      (pattern) =>
        pattern === "*/*" ||
        pattern === "*" ||
        (pattern.startsWith(".")
          ? name.endsWith(pattern)
          : pattern.endsWith("/*")
            ? type.startsWith(pattern.slice(0, -1))
            : pattern === type),
    );
}

function scoreFileInput(input, composer, files) {
  let score = -treeDistance(input, composer) * 8;
  const form = composer.closest("form");
  if (form && input.closest("form") === form) {
    score += 200;
  }
  if (files.length) {
    const accepted = files.filter((file) => acceptsFile(input, file)).length;
    if (accepted === files.length) {
      score += 40;
    } else {
      if (accepted === 0) {
        score -= 120;
      } else {
        score += 10;
      }
    }
    if (files.length > 1) {
      score += input.multiple ? 20 : -40;
    }
  }
  const rect = input.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    score += Math.max(0, 30 - centerDistance(input, composer) / 20);
  }
  return score;
}

function discoverFileInput(composer, files = [], newInputs = [], maxDepth = 8) {
  let strategy = "nearby";
  let candidates = newInputs.filter((element) => element.isConnected && !element.disabled);
  if (candidates.length) {
    strategy = "newly-mounted";
  } else {
    const form = composer.closest("form");
    if (form) {
      candidates = listFileInputs(form);
      if (candidates.length) {
        strategy = "same-form";
      }
    }
  }
  if (!candidates.length) {
    let current = composer;
    for (let depth = 0; depth < maxDepth && current; depth++) {
      const parent = current.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) {
        break;
      }
      candidates = listFileInputs(parent);
      if (candidates.length) {
        strategy = "nearby";
        break;
      }
      current = parent;
    }
  }
  if (!candidates.length) {
    candidates = listFileInputs(document);
    strategy = "global";
  }
  if (!candidates.length) {
    return null;
  }
  if (files.length) {
    const compatible = candidates.filter((input) =>
      files.every((file) => acceptsFile(input, file)),
    );
    if (compatible.length) {
      candidates = compatible;
    } else if (candidates.every((input) => input.accept.trim())) {
      return null;
    }
  }
  const ranked = candidates
    .map((input) => ({
      input,
      score: scoreFileInput(input, composer, files),
    }))
    .sort((left, right) => right.score - left.score);
  return strategy === "global" && ranked.length > 1 && ranked[0].score - ranked[1].score < 20
    ? null
    : {
        input: ranked[0].input,
        strategy,
        candidateCount: candidates.length,
        score: ranked[0].score,
      };
}

export { listFileInputs, discoverFileInput };

// 有些页面已经移除已提交的卡片，却没有重置隐藏 input.files。
// 只排除上次确实提交过的 File 对象，用户随后选择同名文件仍会被识别为未发送。
const submitted = new WeakSet();
// 元宝可能把已使用的 input 留在 body 中，移除其 change 处理器。FileList 为空也不代表控件可复用。
const usedPickers = new WeakSet();
export function markDocumentPicker(input) {
  if (input) usedPickers.add(input);
}
export function rememberSubmitted(files) {
  for (const file of files) submitted.add(file);
}

export function hasUnsentFiles(input) {
  return Array.from(input.files ?? []).some((file) => !submitted.has(file));
}

// 评审 TXT 优先选择同一编辑器的文档控件。平台可能同时挂载图片、头像和文档控件，
// 不能因为一个更近的控件只接受图片就忽略其他候选，也不能随意向网页上的通用表单写入文件。
export function reviewFileInput(
  composer,
  files,
  configured,
  newInputs = [],
  site,
  menuRequired = false,
) {
  const form = composer.closest("form");
  const shell = documentShell(composer, site);
  const candidates = [];
  for (const input of listFileInputs()) {
    if (
      input.matches(":disabled,[aria-disabled=true],[capture],[webkitdirectory]") ||
      hasUnsentFiles(input) ||
      (files.length > 1 && !input.multiple)
    )
      continue;
    if (!files.every((file) => acceptsFile(input, file))) continue;
    if (
      input.closest(
        'nav,aside,[role="log"],[data-message-author-role],[data-message-role],[data-virtual-list-item-key]',
      )
    )
      continue;
    const direct = site && input.matches(site.file);
    const local = shell?.contains(input);
    if (input !== configured && input.form && input.form !== form && !(direct && local)) continue;
    if (
      site &&
      !local &&
      input.closest(
        ".chat-sender,[data-new-input-card],.text-input-field,form[aria-hidden=true],[inert]",
      )
    )
      continue;
    const mounted = newInputs.includes(input);
    // 元宝发起下一次上传时，只允许本次菜单明确触发或新建的文档控件。
    // 即使上次文件名已被标为成功、input 也接受 TXT，亦不能自动复用。
    if (
      site?.localMenu &&
      input !== configured &&
      (usedPickers.has(input) || (menuRequired && !mounted))
    )
      continue;
    if (
      site &&
      !local &&
      !mounted &&
      input !== configured &&
      input.parentElement?.closest(
        '[hidden],[aria-hidden="true"],[inert],[role=dialog],article,[data-role=assistant],[data-role=user]',
      )
    )
      continue;
    const label = [
      input.id,
      input.name,
      input.getAttribute("aria-label"),
      input.getAttribute("data-testid"),
      input.getAttribute("data-test-id"),
      input.getAttribute("data-new-input-control"),
    ].join(" ");
    if (
      /avatar|profile.photo|头像|背景图片|upload[-_]?photos?|camera|image[-_]?only/i.test(label) ||
      /(?:avatar|profile-edit|profile-photo|user-profile)/i.test(input.className)
    )
      continue;
    if (site && !input.accept && /(?:^|[-_ ])(?:photo|image|video)(?:$|[-_ ])/i.test(label))
      continue;
    const explicit = /(?:\.txt\b|text\/(?:plain|\*))/i.test(input.accept);
    const nearby = local || treeDistance(input, composer) <= 9;
    const strategy =
      input === configured
        ? "configured"
        : newInputs.includes(input)
          ? "newly-mounted"
          : form && input.form === form
            ? "same-form"
            : nearby
              ? "nearby"
              : "global";
    if (
      strategy === "global" &&
      !direct &&
      !explicit &&
      !/file[-_]?upload|upload[-_]?file|attach/i.test(label)
    )
      continue;
    const score =
      scoreFileInput(input, composer, files) +
      (site && mounted ? 800 : 0) +
      (direct ? 420 : 0) +
      (local ? 200 : 0) +
      (explicit ? 80 : 0) +
      (strategy === "configured" ? 2400 : 0);
    candidates.push({ input, strategy, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates.length > 1 && candidates[0].score - candidates[1].score < 20) return null;
  return candidates[0] ?? null;
}

// 千问通过 Radix 菜单动态创建文件控件。必须核对所属菜单和完整文案，避开共享屏幕、图片等入口。
export async function mountQwenFileInput(shell, files, signal) {
  const trigger = shell.querySelector('button[aria-label="添加附件"][aria-haspopup=menu]');
  if (!trigger?.id || !isVisible(trigger) || trigger.disabled) return null;
  const current = new Set(listFileInputs());
  const documentItem = () => {
    const menu = [...document.querySelectorAll("[role=menu]")].find(
      (node) => node.getAttribute("aria-labelledby") === trigger.id && isVisible(node),
    );
    const items = [...(menu?.querySelectorAll("[role=menuitem]") ?? [])].filter(
      (node) =>
        node.innerText?.trim() === "上传文档" &&
        !node.matches("[aria-disabled=true],[data-disabled]") &&
        isVisible(node),
    );
    return items.length === 1 ? items[0] : null;
  };
  if (!documentItem()) clickControl(trigger);
  const item = await waitFor(documentItem, { timeout: 1200, signal });
  throwIfAborted(signal);
  if (!item) return null;
  item.click();
  const result = await waitFor(
    () => {
      const login = document.querySelector('[role=dialog] iframe[title="千问登录"]');
      if (login && isVisible(login)) return { login: true };
      const created = listFileInputs().filter(
        (input) => !current.has(input) && files.every((file) => acceptsFile(input, file)),
      );
      return created.length === 1 ? { input: created[0] } : null;
    },
    { timeout: 2000, signal },
  );
  throwIfAborted(signal);
  if (result?.login) throw new OperationError("Sign in to upload a document", "login");
  return result?.input ?? null;
}
