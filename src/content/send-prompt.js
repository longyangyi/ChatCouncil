import { createGeminiWriter, waitForGeminiSubmit } from "./gemini-instruction.js";
// 一次提问分为定位、填写、上传和发送四个阶段。失败时附上阶段与诊断信息，最后清理附件监听。

import { isSerializedFile as isFilePayload } from "../shared/frame-bridge.js";
import { hasRequiredAttachments } from "../shared/file-transfer.js";
import { PlatformErrorType as ContentError } from "../shared/platform-state.js";
import { hasSelector, findElement, isVisible, buildSelector, OperationError } from "./dom.js";
import { throwIfAborted, delay, waitFor } from "./async.js";
import {
  triggerSend,
  isSendReady,
  createProfileButtonResolver,
  reviewSendButton,
  clickControl,
} from "./send-controls.js";
import {
  documentSite,
  documentShell,
  documentSendButton,
  geminiSendTarget,
  checkDocumentAccess,
  mountDocumentInput,
} from "./document-sites.js";
import { runActions } from "./actions.js";
import { configureSearchComposer } from "./search-adapters.js";
import { resolveComposer, findComposer } from "./composer.js";
import {
  listFileInputs,
  discoverFileInput,
  reviewFileInput,
  mountQwenFileInput,
  rememberSubmitted,
  markDocumentPicker,
} from "./file-input.js";
import { discoverSendButton } from "./send-discovery.js";
import { createAttachmentMonitor } from "./attachment-monitor.js";
import {
  hasDraftAttachments,
  markReviewFiles,
  hasReviewLeftovers,
} from "./required-attachments.js";
import { blockFileDialog, attachFiles, attachReviewFiles, draftText } from "./attach.js";
import { editorText, fillEditor } from "./editor.js";
import { cleanReviewDraft, consumeReviewRetry, rememberReviewDraft } from "./review-retry.js";

const FILL_DELAY_MS = 300;
const UPLOAD_DELAY_MS = 300;
const UPLOAD_SEND_TIMEOUT_MS = 30000;
const SEND_TIMEOUT_MS = 10000;

// 手动发送只预填，不执行任何站点发送操作。收到该附件的有效回执后才把控件中的旧 File 视为已提交。
let prepared;
export function confirmPrepared(filename) {
  if (!prepared || prepared.name !== filename) return;
  rememberSubmitted(prepared.files);
  markReviewFiles([{ name: filename }], false);
  prepared = undefined;
}

function ensureReviewText(input, expected, uploaded = false) {
  const actual = draftText(input);
  if (actual === expected.trim()) return;
  if (!actual) {
    throw new OperationError(
      "Review instructions are missing",
      uploaded ? "editor_reset" : "fill_rejected",
    );
  }
  throw new OperationError(
    "Review instructions changed",
    uploaded ? "upload_as_text" : "fill_rejected",
  );
}

async function sendPrompt(config, request, { isFirefox, notify = () => {}, signal, deadline }) {
  const startedAt = Date.now();
  const text = request.text ?? "";
  const report = {
    actions: [],
    page: {
      lang: document.documentElement.lang,
      width: window.innerWidth,
    },
  };
  let attached = false;
  let stage = "input";
  let restoreDialog;
  const requireAttachment = request.requireAttachment === true || request.prepareOnly === true;
  const site = documentSite(config.id);
  const attachFirst = requireAttachment && config.id === "Gemini";
  const verifyButton =
    requireAttachment && (!!site || ["DeepSeek", "DouBao", "Qwen", "QwenChat"].includes(config.id));
  let requiredMonitor;
  let reviewEditor;
  let reviewFile;
  let reviewPicker;
  let reusePrompt = false;
  let changedByUser = false;
  const onBeforeInput = (event) => {
    if (
      event.isTrusted &&
      (event.target === reviewEditor || (attachFirst && event.target?.closest?.(site.editor)))
    )
      changedByUser = true;
  };
  let assignedFiles = [];
  const context = {
    attachments: new Map(),
    signal,
  };
  const runStage = async (actions, actionStage) => {
    throwIfAborted(signal);
    const results = await runActions(actions, actionStage, {
      stopOnFailure: true,
      context,
    });
    throwIfAborted(signal);
    report.actions.push(
      ...results.map((result) => ({
        ...result,
        stage: actionStage,
      })),
    );
    const failure = results.find((result) => !result.ok);
    if (failure) {
      throw new OperationError(
        `${actionStage} action ${failure.type}: ${failure.detail ?? "failed"}`,
        failure.type === "waitForSendReady"
          ? "button_disabled"
          : failure.type === "waitForAttachmentsReady"
            ? "upload_rejected"
            : "action_failed",
      );
    }
  };
  try {
    if (requireAttachment && !hasRequiredAttachments(request.files)) {
      stage = "attach";
      throw new OperationError("Missing or invalid required attachment", "upload_rejected");
    }
    const files = (request.files ?? []).filter(isFilePayload);
    const readinessActions = [
      ...(files.length ? (config.fileSendActions ?? []) : []),
      ...(config.sendActions ?? []),
    ].filter((action) => action.type === "waitForSendReady");
    const profiles = [
      ...new Set(
        readinessActions.flatMap((action) =>
          action.params.profile ? [action.params.profile] : [],
        ),
      ),
    ];
    if (profiles.length > 1) {
      throw new OperationError("Conflicting send readiness profiles");
    }
    const profile = profiles[0];
    let fallbackButton = null;
    attached = files.length === 0;
    await runStage(config.inputActions, "input");
    const resolved = await findComposer(config, signal);
    throwIfAborted(signal);
    report.input = resolved
      ? {
          source: resolved.source,
          selector: resolved.selector,
          score: resolved.score,
        }
      : {
          source: "none",
          selector: "",
        };
    if (!resolved?.element) {
      throw new OperationError("Cannot find composer input", "editor_not_found");
    }
    let input = resolved.element;
    config = configureSearchComposer(config, input, files.length > 0);
    const qwen = config.id === "Qwen" && input.closest("[data-chat-input-shell]");
    if (qwen && !config.sendMethod && !hasSelector(config.sendButtonSelector)) {
      const selector = '[data-chat-input-shell] button[data-session-switch-target="send-query"]';
      const buttons = [...document.querySelectorAll(selector)];
      if (buttons.length === 1 && qwen.contains(buttons[0])) {
        config = { ...config, sendButtonSelector: selector, sendMethod: "click" };
      }
    }
    const getInput = () => {
      if (
        !input.isConnected ||
        !isVisible(input) ||
        (attachFirst && input.closest(".ql-clipboard,[aria-hidden=true],[inert],[hidden]"))
      ) {
        const replacement = resolveComposer(config).element;
        if (
          attachFirst &&
          replacement?.closest(".ql-clipboard,[aria-hidden=true],[inert],[hidden]")
        )
          throw new OperationError("等待 Gemini 输入框重新挂载", "editor_not_found");
        if (!replacement) {
          throw new OperationError("Composer became unavailable", "editor_not_found");
        }
        input = replacement;
      }
      return input;
    };
    if (requireAttachment && request.retryOf) {
      stage = "attach";
      checkDocumentAccess(input, site);
      reusePrompt = await cleanReviewDraft(input, request.retryOf, files[0], signal);
      throwIfAborted(signal);
      if (input !== getInput())
        throw new OperationError("Editor changed", "upload_cleanup_required");
    }
    if (hasReviewLeftovers(input)) {
      stage = "attach";
      attached = false;
      throw new OperationError("请先移除输入框中未发送的互评附件。", "upload_duplicate");
    }
    if (requireAttachment) {
      stage = "attach";
      if (draftText(input) && !(reusePrompt && editorText(input) === request.retryOf.prompt))
        throw new OperationError("The composer contains an unsent draft", "draft_not_empty");
      if (hasDraftAttachments(input))
        throw new OperationError("Remove existing draft attachments", "upload_duplicate");
      checkDocumentAccess(input, site);
      reviewEditor = input;
    }
    stage = "fill";
    report.fill = attachFirst
      ? { status: "deferred" }
      : reusePrompt && editorText(input) === text
        ? { status: "retained", method: "existing" }
        : await fillEditor(
            input,
            text,
            isFirefox ? (config.firefoxInputMethod ?? config.inputMethod) : config.inputMethod,
            signal,
          );
    if (report.fill.status === "executed") {
      await delay(FILL_DELAY_MS, signal);
    }
    throwIfAborted(signal);
    // 千问的 Slate 编辑器、豆包的 ProseMirror 都可能异步重渲染。不要在文本失效时继续上传。
    if (requireAttachment && !attachFirst) ensureReviewText(getInput(), text);
    const profileButton = profile
      ? createProfileButtonResolver(profile, getInput, () => fallbackButton?.() ?? null)
      : null;
    stage = "attach";
    // 部分富文本编辑器会在挂载文件时重建空编辑框。仅在提交之前、同一批附件仍在、
    // 没有用户编辑时补回一次指令，不重新上传或重发。任何非空改动都保留给用户处理。
    let restored = false;
    let geminiWriter;
    const verifyText = async () => {
      if (attachFirst) {
        geminiWriter ??= createGeminiWriter({
          getInput,
          monitor: requiredMonitor,
          text,
          changed: () => changedByUser,
          signal,
          deadline,
          onEditor: (editor) => {
            reviewEditor = editor;
          },
        });
        report.fill = await geminiWriter();
        ensureReviewText(getInput(), text, true);
        return;
      }
      const editor = getInput();
      if (!draftText(editor) && !changedByUser && !restored && requiredMonitor?.hasNewCards()) {
        throwIfAborted(signal);
        restored = true;
        reviewEditor = editor;
        await fillEditor(
          editor,
          text,
          isFirefox ? (config.firefoxInputMethod ?? config.inputMethod) : config.inputMethod,
          signal,
        );
        await delay(FILL_DELAY_MS, signal);
        throwIfAborted(signal);
      }
      ensureReviewText(getInput(), text, true);
    };
    if (requireAttachment) document.addEventListener("beforeinput", onBeforeInput, true);
    if (files.length) {
      restoreDialog = blockFileDialog();
      // 优先使用文档控件，保留已有的显式站点策略及图片粘贴。
      const documents = files.every((file) =>
        /\.(?:txt|md|csv|pdf|docx?|xlsx?|pptx?)$/i.test(file.name),
      );
      const siteDocument = !!site && (requireAttachment || documents);
      const documentUpload =
        documents &&
        (siteDocument ||
          (["DouBao", "DeepSeek", "Qwen"].includes(config.id) && !config.attachMethod));
      const preferDocumentInput = requireAttachment || documentUpload;
      const useFileInput = preferDocumentInput || config.attachMethod === "input";
      const existing = new Set(useFileInput ? listFileInputs() : []);
      // 元宝旧配置用 SVG 路径选择上传图片，再等待 accept 含 .png。文档必须使用本地文件入口。
      if (!siteDocument) await runStage(config.fileInputActions, "fileInput");
      // 豆包仅在点击附件按钮后才创建隐藏文件控件。系统选择框由 blockFileDialog 拦截。
      const doubaoFileInput = () =>
        document.querySelector('input[data-testid="upload-file-input"][type=file]');
      const doubao = preferDocumentInput && config.id === "DouBao";
      if (doubao && !doubaoFileInput()) {
        const upload = document.querySelector('button[data-testid="upload_file_button"]');
        if (upload && !upload.disabled && (!upload.form || upload.type !== "submit")) {
          upload.click();
          await waitFor(doubaoFileInput, { timeout: 3000, signal });
          throwIfAborted(signal);
        }
      }
      const newInputs =
        useFileInput && config.fileInputActions?.length
          ? listFileInputs().filter((candidate) => !existing.has(candidate))
          : [];
      input = getInput();
      let fileInput = null;
      let source = "none";
      let strategy = "none";
      if (preferDocumentInput) {
        const menuRequired = !!(
          siteDocument &&
          site.localMenu &&
          documentShell(input, site)?.querySelector(site.trigger)
        );
        const configured =
          (doubao && doubaoFileInput()) ||
          (hasSelector(config.fileInputSelector) ? findElement(config.fileInputSelector) : null);
        const resolveDocument = (requested, beforeLocal = existing) =>
          reviewFileInput(
            getInput(),
            files,
            siteDocument ? requested : configured,
            siteDocument
              ? listFileInputs().filter((control) => !beforeLocal.has(control))
              : newInputs,
            siteDocument ? site : undefined,
            menuRequired,
          );
        let match = resolveDocument();
        if (siteDocument) checkDocumentAccess(input, site);
        if (!match && siteDocument) {
          match = await mountDocumentInput(input, site, resolveDocument, signal, clickControl);
          input = getInput();
          checkDocumentAccess(input, site);
        }
        if (!match && qwen && !config.attachMethod && (documentUpload || requireAttachment)) {
          const mounted = await mountQwenFileInput(qwen, files, signal);
          input = getInput();
          if (mounted) match = reviewFileInput(input, files, mounted, [mounted]);
        }
        if (match) {
          fileInput = match.input;
          strategy = match.strategy;
          source = match.input === configured ? "configured" : "auto";
        }
      } else if (useFileInput && hasSelector(config.fileInputSelector)) {
        const configured = findElement(config.fileInputSelector);
        if (!(configured instanceof HTMLInputElement) || configured.type !== "file") {
          throw new OperationError("Configured file input is missing", "upload_input_missing");
        }
        fileInput = configured;
        source = "configured";
        strategy = "configured";
      } else if (useFileInput) {
        const match = discoverFileInput(input, files, newInputs);
        if (match) {
          fileInput = match.input;
          source = "auto";
          strategy = match.strategy;
        }
      }
      for (const action of config.fileSendActions ?? []) {
        if (!(
          action.type !== "waitForAttachmentsReady" ||
          context.attachments.has(action.params.profile)
        )) {
          context.attachments.set(
            action.params.profile,
            createAttachmentMonitor(action.params.profile, getInput, files),
          );
        }
      }
      let getButton;
      if (requireAttachment) {
        // 在触发文件事件前记录已有卡片。不能仅凭粘贴成功或已启用发送按钮推断上传完成。
        getButton = () => {
          if (attachFirst) {
            const target = geminiSendTarget(getInput());
            return target.button ?? target.candidate ?? null;
          }
          if (verifyButton) {
            const button = documentSendButton(getInput(), site) ?? reviewSendButton(getInput());
            if (button) return button;
            if (site) return null;
          }
          if (hasSelector(config.sendButtonSelector)) return findElement(config.sendButtonSelector);
          const candidate = profileButton?.();
          if (candidate || config.discovery?.sendButton === false) return candidate;
          const ranking = discoverSendButton(getInput());
          return ranking.confident ? ranking.best : null;
        };
        requiredMonitor = createAttachmentMonitor("required", getInput, files, getButton);
        if (requiredMonitor.existing || hasDraftAttachments(input))
          throw new OperationError("Remove existing attachment", "upload_duplicate");
        if (!attachFirst) ensureReviewText(input, text);
        else if (
          changedByUser ||
          (draftText(input) && !(reusePrompt && editorText(input) === text))
        )
          throw new OperationError("请先处理用户草稿", "draft_not_empty");
      }
      const preferred =
        documentUpload && fileInput
          ? "input"
          : siteDocument && !fileInput
            ? config.id === "Gemini" || config.id === "HunYuan"
              ? "drop"
              : "paste"
            : qwen && !fileInput && !config.attachMethod && (documentUpload || requireAttachment)
              ? "drop"
              : config.attachMethod;
      const options = { input, files, fileInput, preferred, signal, deadline };
      if (site?.localMenu && preferred === "input") markDocumentPicker(fileInput);
      if (requireAttachment) {
        consumeReviewRetry(request.retryOf);
        markReviewFiles(files, true);
        if (files.length === 1) reviewFile = files[0];
      }
      report.attach = {
        ...(requireAttachment
          ? await attachReviewFiles(options, requiredMonitor, getInput, getButton)
          : await attachFiles(options)),
        fileInputSource: source,
        fileInputStrategy: strategy,
        fileInputSelector: fileInput ? buildSelector(fileInput) : "",
      };
      attached = !requireAttachment;
      if (report.attach.method === "input" && fileInput) {
        reviewPicker = fileInput;
        assignedFiles = Array.from(fileInput.files ?? []).filter((file) =>
          files.some(
            (expected) => expected.name === file.name && expected.buffer.byteLength === file.size,
          ),
        );
      }
      await delay(UPLOAD_DELAY_MS, signal);
      restoreDialog();
      restoreDialog = undefined;
      if (requiredMonitor) {
        if (attachFirst) {
          // 上传预览和文本区可能分两次挂载。编辑器恢复之前不能将剪贴板占位区当成输入框。
          const mounted = await waitFor(() => getInput(), {
            timeout: Math.min(5000, Math.max(0, (deadline ?? Infinity) - Date.now() - 200)),
            signal,
          });
          throwIfAborted(signal);
          if (!mounted) throw new OperationError("Gemini 输入框暂不可用", "editor_not_found");
        }
        checkDocumentAccess(getInput(), site, { afterUpload: attachFirst });
        await verifyText();
        const timeout = Math.max(0, Math.min(120000, (deadline ?? Infinity) - Date.now() - 250));
        const check = await requiredMonitor.wait({ timeout, stableMs: 500 }, signal);
        throwIfAborted(signal);
        checkDocumentAccess(getInput(), site, { afterUpload: attachFirst });
        if (!check.ok) throw new OperationError(check.detail, requiredMonitor.failureCode());
        await verifyText();
        if (attachFirst) {
          // Gemini 可能在提交按钮出现前再清空一次编辑器。再次核验后再决定点击或回车。
          await delay(280, signal);
          await verifyText();
        }
        attached = true;
        report.attach.verified = true;
      }
    }
    if (requireAttachment && request.prepareOnly) {
      throwIfAborted(signal);
      ensureReviewText(getInput(), text, true);
      if (!requiredMonitor?.stillReady() || !attached)
        throw new OperationError("Attachment missing", "upload_removed");
      prepared = { name: files[0].name, files: assignedFiles };
      return { ok: true, status: "prepared", attached: true };
    }
    stage = "send";
    input = getInput();
    let buttonScore;
    let buttonCandidates = [];
    const discoverButton =
      config.discovery?.sendButton === false
        ? null
        : () => {
            const ranking = discoverSendButton(getInput());
            buttonScore = ranking.candidates[0]?.score;
            buttonCandidates = ranking.candidates.slice(0, 8).map((candidate) => ({
              selector: buildSelector(candidate.element),
              score: candidate.score,
              reasons: candidate.reasons,
            }));
            return ranking.confident ? ranking.best : null;
          };
    fallbackButton = discoverButton;
    const resolveButton = profileButton
      ? () => {
          const candidate = profileButton();
          if (candidate) {
            buttonCandidates = [
              {
                selector: buildSelector(candidate),
                score: 0,
                reasons: [`profile:${profile}`],
              },
            ];
          }
          return candidate;
        }
      : discoverButton;
    const configuredButton = hasSelector(config.sendButtonSelector)
      ? () => findElement(config.sendButtonSelector)
      : null;
    const resolveControl = configuredButton ?? resolveButton ?? (() => null);
    const trustedButton = () =>
      attachFirst
        ? geminiSendTarget(getInput()).button
        : (documentSendButton(getInput(), site) ?? reviewSendButton(getInput(), resolveControl()));
    context.resolveSendButton = verifyButton ? trustedButton : resolveControl;
    // 没有可信按钮时，只能在附件已确认且编辑器可用的前提下选择回车。点击后绝不改试回车。
    const candidate = verifyButton && !attachFirst ? resolveControl() : null;
    const useEnter =
      verifyButton &&
      !attachFirst &&
      !trustedButton() &&
      !config.sendMethod &&
      !configuredButton &&
      (!candidate || isSendReady(candidate, profile));
    if (files.length) {
      const actions = useEnter
        ? config.fileSendActions?.filter((action) => action.type !== "waitForSendReady")
        : config.fileSendActions;
      await runStage(actions, "fileSend");
    }
    await runStage(config.sendActions, "send");
    const gemini = attachFirst
      ? await waitForGeminiSubmit({
          getInput,
          verifyText,
          changed: () => changedByUser,
          monitor: requiredMonitor,
          text,
          signal,
          deadline,
        })
      : null;
    input = getInput();
    const waitForButton = [
      ...(files.length ? (config.fileSendActions ?? []) : []),
      ...(config.sendActions ?? []),
    ].some((action) => action.type === "waitForSendReady");
    const result = await triggerSend({
      input,
      configuredButton: verifyButton ? trustedButton : configuredButton,
      discoveredButton: verifyButton ? null : resolveButton,
      directClick: !!gemini,
      preferred:
        gemini?.method ??
        (useEnter ? "enter" : (config.sendMethod ?? (waitForButton ? "click" : undefined))),
      buttonWaitTimeout: files.length
        ? UPLOAD_SEND_TIMEOUT_MS
        : request.waitForSendButton === true
          ? SEND_TIMEOUT_MS
          : 0,
      isButtonReady: (button) =>
        isSendReady(button, profile) && (!verifyButton || button === trustedButton()),
      onDispatch:
        requireAttachment && request.dispatchId
          ? () => notify("councilDispatching", { id: request.dispatchId })
          : undefined,
      beforeDispatch: requireAttachment
        ? () => {
            checkDocumentAccess(getInput(), site, { afterUpload: attachFirst });
            if (gemini) {
              const now = geminiSendTarget(getInput());
              if (
                changedByUser ||
                getInput() !== gemini.editor ||
                now.blocked ||
                now.ambiguous ||
                now.disabled ||
                now.button !== gemini.button
              ) {
                throw new OperationError("Gemini 发送条件已变化", "button_disabled");
              }
            }
            ensureReviewText(getInput(), text, true);
            if (!requiredMonitor?.stillReady()) {
              throw new OperationError(
                "Required attachment unavailable before sending",
                requiredMonitor?.failureCode() ?? "upload_unconfirmed",
              );
            }
          }
        : () => {
            if (hasReviewLeftovers(input)) {
              stage = "attach";
              attached = false;
              throw new OperationError("请先移除输入框中未发送的互评附件。", "upload_duplicate");
            }
          },
      signal,
    });
    // 触发 click / Enter 后页面仍可能拒收。仅在本轮卡片离开编辑区后，才解除残留保护。
    if (requireAttachment && !requiredMonitor?.stillReady()) markReviewFiles(files, false);
    rememberSubmitted(assignedFiles);
    report.send = {
      ...result,
      buttonSelector: result.buttonSource === "none" ? "" : (result.target ?? ""),
      buttonScore,
      buttonCandidates,
    };
    report.durationMs = Date.now() - startedAt;
    console.debug("[AI评审团] operations executed", config.id, report);
    if (!signal?.aborted) {
      notify("contentReady");
    }
    return {
      ok: true,
      status: "executed",
      attached,
      report,
    };
  } catch (error) {
    // 仅清理本次自动填入且未被用户修改的指令。用户已有输入、后续编辑及附件一律不删除。
    const keepReview = report.attach?.verified && requiredMonitor?.stillReady();
    if (
      !keepReview &&
      !changedByUser &&
      reviewEditor?.isConnected &&
      editorText(reviewEditor) === text
    ) {
      try {
        await fillEditor(reviewEditor, "");
      } catch {}
    }
    if (
      requireAttachment &&
      (error?.detail?.startsWith("upload_") || error?.detail === "editor_reset")
    ) {
      stage = "attach";
      attached = false;
    }
    const type = stage === "attach" ? ContentError.AttachFailed : ContentError.SendFailed;
    const detail =
      (error instanceof OperationError && error.detail) ||
      (stage === "fill" ? "fill_rejected" : stage === "attach" ? "upload_rejected" : "other");
    const status = error instanceof OperationError ? "blocked" : "error";
    const message = error instanceof Error ? error.message : String(error);
    report.durationMs = Date.now() - startedAt;
    if (!signal?.aborted) {
      notify("contentError", {
        type,
        extra: message,
      });
    }
    if (!signal?.aborted) {
      notify("logError", {
        error: {
          message,
          stack: error instanceof Error ? error.stack : undefined,
        },
        extra: {
          chatAppId: config.id,
          contentUrl: location.href,
          action: "sendText",
          stage,
          status,
          report: JSON.stringify(report),
        },
      });
    }
    return {
      ok: false,
      status,
      attached,
      error: {
        type,
        message: message || "Operation failed",
        stage,
        detail,
      },
      report,
    };
  } finally {
    if (requireAttachment) document.removeEventListener("beforeinput", onBeforeInput, true);
    restoreDialog?.();
    requiredMonitor?.dispose();
    context.attachments?.forEach((monitor) => monitor.dispose());
    if (reviewFile) {
      rememberReviewDraft(
        reviewEditor,
        reviewFile,
        text,
        reviewPicker,
        assignedFiles,
        changedByUser,
      );
    }
  }
}

export { sendPrompt };
