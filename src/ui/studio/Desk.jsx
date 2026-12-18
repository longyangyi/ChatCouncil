import * as React from "react";
import { ThunderboltFilled, ReloadOutlined, EditOutlined, MoonOutlined, SunOutlined } from "@ant-design/icons";
import { useCopy } from "../council/copy.js";
import { Report, Copy } from "../council/Report.jsx";
import { PlatformLogo } from "../platforms/PlatformLogo.jsx";

import { Panes } from "./Panes.jsx";

import { QuestionBar } from "./QuestionBar.jsx";
import { useReview } from "./useReview.js";
import { TimeControls } from "../council/TimeControls.jsx";
import { Countdown } from "../council/Countdown.jsx";
import { useOptions } from "../hooks/useOptions.js";
import { useAction } from "../hooks/useAction.js";

function ThemeToggle() {
  const tr = useCopy();
  const { isDarkMode, setOptions } = useOptions();
  const run = useAction();
  const label = isDarkMode
    ? tr("切换到亮色模式", "Switch to light mode")
    : tr("切换到暗色模式", "Switch to dark mode");
  return (
    <button
      type="button"
      className="theme-toggle"
      title={label}
      aria-label={label}
      onClick={() => run(() => setOptions({ themeMode: isDarkMode ? "light" : "dark" }))}
    >
      {isDarkMode ? <SunOutlined /> : <MoonOutlined />}
    </button>
  );
}

function InitialAnswers({ review }) {
  const tr = useCopy();
  const [editing, setEditing] = React.useState();
  const [reading, setReading] = React.useState(false);
  const counts = new Map(review.valid.map(({ id, text }) =>
    [id, Array.from(text.replace(/\s/gu, "")).length]));
  const questionRef = React.useRef(null);
  const [expanded, setExpanded] = React.useState(false);
  const [overflowing, setOverflowing] = React.useState(false);
  React.useLayoutEffect(() => {
    const node = questionRef.current;
    const measure = () => {
      const line = parseFloat(getComputedStyle(node).lineHeight);
      setOverflowing(node.scrollHeight > 3 * line + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [review.question]);
  const states = {
    ready: tr("已收集", "Ready"),
    busy: tr("生成中", "Writing"),
    waiting: tr("等待回答", "Waiting"),
    reading: tr("核对回答", "Checking"),
    failed: tr("请粘贴回答", "Skipped"),
  };
  const reasons = {
    differentQuestion: tr("请核对提问", "Question mismatch"),
    changedChat: tr("会话已切换", "Chat changed"),
    missingBaseline: tr("请粘贴本轮回答", "No baseline"),
    stale: tr("等待新回答", "Awaiting new answer"),
    unavailable: tr("暂未读到正文", "Reading unavailable"),
    sendFailed: tr("提问未送达", "Not sent"),
    timeout: tr("超时，请粘贴回答", "Timed out"),
    tooLarge: tr("回答过长", "Too long"),
  };
  const counting = review.autoEligible && review.deadline > 0;
  const waiting = review.entries.some((item) =>
    ["waiting", "busy", "reading"].includes(item.state),
  );

  return (
    <>
      <div className="queue-scroll">
        <div className="queue-heading">
          <b>{tr("本轮问题", "Question")}</b>
          {review.question && <Copy text={review.question}>{tr("复制", "Copy")}</Copy>}
        </div>
        <p id="council-question" dir="auto" ref={questionRef} className={expanded ? "" : "collapsed"}>
          {review.question || tr("暂无本轮问题", "No question yet")}
        </p>
        {overflowing && (
          <button type="button" className="question-toggle" aria-controls="council-question"
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? tr("收起", "Collapse") : tr("展开全文", "Show more")}
          </button>
        )}
        <div className="queue-heading">
          <b>{tr("有效回答", "Answers")}</b>
          <span>
            {review.valid.length} / {review.entries.length}
          </span>
          <button
            className="reread-answers"
            type="button"
            disabled={reading}
            title={tr("重新读取回答", "Read answers again")}
            aria-label={tr("重新读取回答", "Read answers again")}
            onClick={async () => {
              setReading(true);
              try {
                await review.readCurrent();
              } finally {
                setReading(false);
              }
            }}
          >
            <ReloadOutlined spin={reading} />
            <span>{tr("重新读取回答", "Read answers again")}</span>
          </button>
        </div>
        {review.entries.map((item) => (
          <div
            key={item.id}
            data-state={item.state}
            data-app-id={item.appId}
            className="queue-answer"
          >
            <button type="button" onClick={() => setEditing(editing === item.id ? null : item.id)}>
              <PlatformLogo appId={item.appId} name={item.name} />
              <b>{item.name}</b>
              <span>{counts.has(item.id) ? counts.get(item.id).toLocaleString() + tr(" 字", " chars") : reasons[item.reason] ?? states[item.state]}</span>
              <EditOutlined />
            </button>
            {editing === item.id && (
              <textarea
                rows={5}
                aria-label={item.name}
                placeholder={tr("粘贴回答", "Paste answer")}
                value={item.text ?? ""}
                onChange={(e) => review.edit(item.id, e.target.value, item.conversation)}
              />
            )}
          </div>
        ))}
      </div>
      <div className="setup-actions">
        {counting && waiting && (
          <div className="remaining" data-action="review">
            <span>
              <Countdown end={review.deadline} /> {tr("秒后开始互评", "s to review")}
            </span>
            <button type="button" className="wait-more" onClick={review.extend}>
              {tr("继续等待 +" + review.times.initial + " 秒", "Wait +" + review.times.initial + "s")}
            </button>
          </div>
        )}
        <button
          className="strong start-from-sheet council-start"
          disabled={!review.canStart}
          onClick={review.start}
        >
          {tr("开始互评", "Start review")}
        </button>
      </div>
    </>
  );
}

function Results({ review }) {
  const tr = useCopy();
  const { state, session } = review;
  const step = state.phase === "setup" ? 0 : 1;
  return (
    <aside aria-label={tr("AI评审团", "AI Council")} className="review-desk">
      <header>
        <img src="/img/mark.svg" width="27" height="27" alt="" />
        <h2>{tr("AI评审团", "AI Council")}</h2>
        <ThemeToggle />
        {review.automatic && <TimeControls review={review} />}
        <button
          type="button"
          className="auto-review"
          aria-label={tr("全流程自动模式", "Automatic mode")}
          aria-pressed={review.automatic}
          onClick={review.toggleAuto}
          title={
            review.automatic
              ? tr("切换为全程手动", "Switch to manual")
              : tr("开启自动互评和整合", "Automate review and synthesis")
          }
        >
          <ThunderboltFilled />
          <span>{review.automatic ? tr("自动", "Auto") : tr("手动", "Manual")}</span>
        </button>
      </header>
      <div className="phase-track">
        {[
          tr("初答", "Ask"),
          tr("互评与结果", "Review & results"),
        ].map((name, i) => (
          <span
            key={i}
            aria-current={i === step ? "step" : undefined}
            className={i <= step ? "reached" : ""}
          >
            <b>{i < step || state.phase === "done" ? "✓" : i + 1}</b>
            {name}
          </span>
        ))}
      </div>
      <div className="review-content">
        {state.phase === "setup" ? (
          <InitialAnswers key={review.round?.id ?? "fresh"} review={review} />
        ) : (
          <Report
            session={session}
            state={state}
            automatic={review.automatic}
            times={review.times}
          />
        )}
      </div>
    </aside>
  );
}

export function Desk({
  state,
  options,
  columns,
  initialQuery,
  launchPending,
  clearLaunchDraft,
  presetIds,
}) {
  const review = useReview(state.activePresetId, state.groups, presetIds);
  return (
    <>
      <main className="hub-main">
        <div className="desk-surface">
          <Panes state={state} columns={columns} preference={options.windowZoom} review={review} />
        </div>
        <QuestionBar
          initialQuery={initialQuery}
          launchPending={launchPending}
          clearLaunchDraft={clearLaunchDraft}
          activePresetId={state.activePresetId}
          presetIds={presetIds}
          review={review}
          columns={columns}
        />
      </main>
      <Results review={review} />
    </>
  );
}
