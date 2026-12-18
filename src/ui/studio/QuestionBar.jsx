import { ConversationPicker } from "../workspace/ConversationPicker.jsx";
import { PlatformPicker } from "./PlatformPicker.jsx";
import * as React from "react";
import { Input, message } from "antd";
import { ArrowUpOutlined, PaperClipOutlined } from "@ant-design/icons";
import { chatRegistry, hubLayout } from "../runtime/hub.js";
import { startRound } from "../council/round.js";
import { useCopy } from "../council/copy.js";
import { useComposer } from "../composer/drafts.js";
import { useComposerFocus } from "../composer/focus.js";
import { broadcastMessage } from "../composer/navigation.js";
import { Attachments } from "../composer/Attachments.jsx";
import { ViewControls } from "../composer/ViewControls.jsx";
import { useShortcuts } from "../shortcuts/useShortcuts.js";

export function QuestionBar({
  review,
  columns,
  initialQuery,
  launchPending,
  clearLaunchDraft,
  activePresetId,
  presetIds,
}) {
  const tr = useCopy();
  const input = React.useRef(null);
  const picker = React.useRef(null);
  const [dragging, setDragging] = React.useState(false);
  const {
    inputValue,
    setInputValue,
    addFiles,
    removeAttachment,
    attachments,
    preparing,
    sendDraft,
  } = useComposer(initialQuery, activePresetId, presetIds);
  const { sendKeyMode } = useShortcuts();
  const count = review.entries.length;
  const busy = preparing || launchPending || review.isBusy;
  const captureFocus = useComposerFocus(input, true, !busy, launchPending);
  React.useEffect(() => {
    if (clearLaunchDraft) setInputValue((current) => (current === initialQuery ? "" : current));
  }, [clearLaunchDraft, initialQuery]);
  const attach = (files) => {
    if (busy) return;
    if (addFiles(Array.from(files))) message.warning(tr("最多添加 10 个文件", "Up to 10 files"));
    input.current?.focus();
  };
  const send = async (method) => {
    if (busy || !count || (!inputValue.trim() && !attachments.length)) return;
    const restore = captureFocus();
    let round;
    try {
      const outcomes = await sendDraft((text, files, release) =>
        broadcastMessage(
          text,
          files,
          release,
          () => {
            const allowed = new Set(review.entries.map((item) => item.id));
            const pages = chatRegistry.all().filter((handle) => allowed.has(handle.instanceId));
            round = startRound(activePresetId, text, pages, { hasAttachments: !!files.length });
            return pages;
          },
          { input_method: method },
          (result) => round.onResult(result),
        ),
      );
      if (
        outcomes?.length &&
        outcomes.every((item) => !item.result?.ok) &&
        hubLayout.getState().activePresetId === activePresetId
      ) {
        message.warning(tr("未能发送，请检查平台登录状态", "Check platform sign-in"));
      }
    } catch {
      message.error(tr("发送失败", "Could not send"));
    } finally {
      round?.finish();
      restore?.();
    }
  };
  return (
    <footer className="composer-bar">
      <div className="bar-controls">
        <ConversationPicker disabled={busy} />
        <PlatformPicker disabled={busy} />
        <ViewControls columns={columns} />
      </div>
      <div
        className={"composer" + (dragging ? " dragging" : "")}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          attach(event.dataTransfer.files);
        }}
      >
        <Attachments
          attachments={attachments}
          onRemove={removeAttachment}
          removeLabel={tr("移除", "Remove")}
        />
        <div className="compose-line">
          <input
            type="file"
            ref={picker}
            hidden
            multiple
            onChange={(e) => {
              attach(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            className="icon-btn attach-button"
            title={tr("添加附件", "Attach files")}
            aria-label={tr("添加附件", "Attach files")}
            disabled={busy || !count || attachments.length >= 10}
            onClick={() => picker.current?.click()}
          >
            <PaperClipOutlined />
          </button>
          <Input.TextArea
            ref={input}
            variant="borderless"
            value={inputValue}
            disabled={busy || !count}
            autoSize={{ minRows: 1, maxRows: 6 }}
            aria-label={tr("统一提问", "Message")}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={
              !count
                ? tr("请添加平台", "Add a platform")
                : tr("向 " + count + " 个 AI 提问", "Ask " + count + " AIs")
            }
            onPaste={(e) => {
              const files = e.clipboardData.files;
              if (files.length) {
                e.preventDefault();
                attach(files);
                const text = e.clipboardData.getData("text/plain");
                if (text)
                  setInputValue(
                    inputValue.slice(0, e.target.selectionStart) +
                      text +
                      inputValue.slice(e.target.selectionEnd),
                  );
              }
            }}
            onPressEnter={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (sendKeyMode === "enter" ? event.shiftKey : !event.ctrlKey && !event.metaKey)
                return;
              event.preventDefault();
              void send("enter");
            }}
          />
          <button
            className="composer-submit"
            aria-label={tr("发送", "Send")}
            title={tr("发送", "Send")}
            disabled={busy || !count || (!inputValue.trim() && !attachments.length)}
            onClick={() => void send("button")}
          >
            <ArrowUpOutlined />
          </button>
        </div>
      </div>
    </footer>
  );
}
