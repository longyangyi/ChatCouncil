// 上传前保存原有卡片快照，持续追踪新增附件。只有所有附件完成并稳定一段时间后才允许发送。

import { normalizeText } from "./dom.js";
import { waitFor } from "./async.js";
import { observeZhihuAttachments } from "./zhihu-attachments.js";
import { observeAttachments } from "./attachment-cards.js";
import { createRequiredAttachmentReader } from "./required-attachments.js";

function createAttachmentMonitor(profileName, getComposer, files, getSendButton) {
  const profile = {
    required: { observe: createRequiredAttachmentReader(getSendButton), groupByFilename: true },
    zhihu: {
      observe: observeZhihuAttachments,
      groupByFilename: true,
      pendingPhase: "parse",
    },
    copilot: {
      observe: (composer, uploads) => observeAttachments("copilot", composer, uploads),
    },
    "qwen-chat": {
      observe: (composer, uploads) => observeAttachments("qwen-chat", composer, uploads),
    },
    zai: {
      observe: (composer, uploads) => observeAttachments("zai", composer, uploads),
    },
    metaso: {
      observe: (composer, uploads) => observeAttachments("metaso", composer, uploads),
      allowReusedResource: true,
    },
    longcat: {
      observe: (composer, uploads) => observeAttachments("longcat", composer, uploads),
    },
    yuewen: {
      observe: (composer, uploads) => observeAttachments("yuewen", composer, uploads),
    },
    diandian: {
      observe: (composer, uploads) => observeAttachments("diandian", composer, uploads),
    },
  }[profileName];
  const readCards = () => profile.observe(getComposer(), files);
  const expectedCounts = new Map();
  for (const file of files) {
    const key = profile.groupByFilename ? normalizeText(file.name) : "*";
    expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
  }
  const initial = readCards();
  const originalElements = new Map(initial.map((card) => [card, card.element]));
  const fingerprint = (card) => `${card.fingerprint}\0${card.status}`;
  const fingerprints = new Map(initial.map((card) => [card, fingerprint(card)]));
  const seenPending = new Set();
  let added = [];
  let missing = files.length;
  let failed = false;
  let wasReady = false;
  let resets = 0;
  let confirmedAtReset;
  let pending = false;
  let seen = initial.length > 0;
  let duplicate = false;
  const allReady = () =>
    !!files.length &&
    !duplicate &&
    !missing &&
    !pending &&
    !!added.length &&
    added.every((card) => card.status === "ready");
  const update = () => {
    const cards = readCards();
    seen ||= cards.length > 0;
    if (profileName === "required" && cards.length > files.length) duplicate = true;
    pending = cards.some((card) => card.status === "pending");
    failed ||= cards.some((card) => card.status === "failed");
    added = [];
    missing = 0;
    for (const [name, count] of expectedCounts) {
      const current = cards.filter((card) => card.name === name);
      const baseline = initial.filter(
        (card) =>
          card.name === name &&
          !(
            profile.allowReusedResource &&
            current.some(
              (candidate) =>
                candidate.element === originalElements.get(card) &&
                !!candidate.resourceKey &&
                candidate.resourceKey !== card.resourceKey,
            )
          ),
      );
      const existing = new Set(baseline.map((card) => originalElements.get(card)));
      const detached = baseline.filter(
        (card) => !current.some((candidate) => candidate.element === originalElements.get(card)),
      );
      for (const card of baseline) {
        const match = current.find((candidate) => candidate.element === originalElements.get(card));
        if (match) {
          fingerprints.set(card, fingerprint(match));
        }
      }
      const byFingerprint = new Map();
      for (const card of detached) {
        const key = fingerprints.get(card);
        byFingerprint.set(key, [...(byFingerprint.get(key) ?? []), card]);
      }
      const fresh = current.filter((card) => {
        if (existing.has(card.element)) {
          return false;
        }
        const previous = byFingerprint.get(fingerprint(card))?.pop();
        return (
          !previous ||
          (originalElements.set(previous, card.element),
          fingerprints.set(previous, fingerprint(card)),
          false)
        );
      });
      missing += Math.max(0, count - fresh.length, baseline.length + count - current.length);
      fresh.forEach((card) => {
        if (
          card.status === "pending" &&
          (!profile.pendingPhase || card.phase === profile.pendingPhase)
        ) {
          seenPending.add(card.element);
        }
        added.push(
          card.status === "ready" && !card.explicitReady && !seenPending.has(card.element)
            ? {
                ...card,
                status: "unknown",
              }
            : card,
        );
      });
    }
    const ready = allReady();
    if (wasReady && !ready) {
      resets++;
    }
    wasReady = ready;
  };
  const observer = new MutationObserver(() => {
    try {
      update();
    } catch {
      added = [];
      missing = files.length;
      pending = true;
      if (wasReady) {
        resets++;
      }
      wasReady = false;
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    characterData: true,
  });
  return {
    existing: initial.length > 0,
    seen() {
      update();
      return seen;
    },
    // 仅说明新卡片存在，不能代替 wait / stillReady 的发送前校验。
    hasNewCards() {
      try {
        update();
        return !failed && !duplicate && !missing && added.length === files.length;
      } catch {
        return false;
      }
    },
    failureCode() {
      if (duplicate) return "upload_duplicate";
      if (failed) return "upload_rejected";
      if (missing) return seen ? "upload_removed" : "upload_missing";
      return pending ? "upload_pending" : "upload_unconfirmed";
    },
    async wait(options, signal) {
      let readySince;
      let lastReset = resets;
      const stableMs = options.stableMs ?? 300;
      const outcome = (await waitFor(
        () => {
          update();
          return failed || duplicate
            ? {
                ok: false,
                detail: `${profileName}: attachment parsing/upload failed`,
              }
            : (lastReset !== resets && ((readySince = undefined), (lastReset = resets)),
              allReady()
                ? ((readySince ??= Date.now()),
                  Date.now() - readySince >=
                  (added.some((card) => card.inferred) ? Math.max(1400, stableMs) : stableMs)
                    ? {
                        ok: true,
                        detail: `${profileName}: ${files.length} new attachment(s) ready`,
                      }
                    : null)
                : ((readySince = undefined), null));
        },
        {
          timeout: options.timeout ?? 60000,
          signal,
        },
      )) || {
        ok: false,
        detail: `${profileName}: ${missing ? "new attachment not registered" : pending || added.some((card) => card.status === "pending") ? "attachment still uploading/parsing" : "attachment readiness unknown (no recognized state transition)"}`,
      };
      if (outcome.ok) confirmedAtReset = lastReset;
      return outcome;
    },
    // 等待平台发送按钮期间，用户可能删除附件，或平台可能在后续解析时报告失败。
    stillReady() {
      try {
        update();
        return !failed && confirmedAtReset === resets && allReady();
      } catch {
        return false;
      }
    },
    dispose() {
      observer.disconnect();
    },
  };
}

export { createAttachmentMonitor };
