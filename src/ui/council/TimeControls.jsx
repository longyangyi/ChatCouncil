import * as React from "react";
import { Popover, Button } from "antd";
import { ClockCircleOutlined } from "@ant-design/icons";
import { DEFAULT_TIMES, MAX_SECONDS } from "./timing.js";
import { useCopy } from "./copy.js";

export function TimeControls({ review }) {
  const tr = useCopy();
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState(review.times);
  const labels = {
    initial: tr("初答", "Answers"),
    review: tr("互评与结果", "Review & results"),
    rank: tr("缺票补交", "Missing votes"),

  };
  const invalid = Object.keys(DEFAULT_TIMES).some((key) => {
    const value = Number(draft[key]);
    return !Number.isInteger(value) || value < 1 || value > MAX_SECONDS;
  });
  const title = tr("阶段等待时间", "Timeouts");
  return (
    <Popover
      open={open}
      trigger="click"
      placement="bottomRight"
      onOpenChange={(next) => {
        if (next) setDraft(review.times);
        setOpen(next);
      }}
      destroyOnHidden
      content={
        <form
          className="timeout-menu"
          onSubmit={(e) => {
            e.preventDefault();
            if (invalid) return;
            review.saveTimes(draft);
            setOpen(false);
          }}
        >
          <div className="time-title">
            <b>{title}</b>
            <small>{tr("单位为秒", "Seconds")}</small>
          </div>
          {Object.entries(labels).map(([key, label]) => (
            <label key={key}>
              <span>{label}</span>
              <input
                type="number"
                name={key}
                min={1}
                max={MAX_SECONDS}
                step={1}
                value={draft[key]}
                required
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
          {invalid && (
            <small role="alert">
              {tr(
                "请输入 1–3600 的整数。",
                "Enter 1–3600 seconds.",
              )}
            </small>
          )}
          <div className="time-title">
            <Button
              type="text"
              size="small"
              htmlType="button"
              onClick={() => setDraft(DEFAULT_TIMES)}
            >
              {tr("恢复默认值", "Defaults")}
            </Button>
            <Button className="timeout-save" disabled={invalid} type="primary" htmlType="submit">
              {tr("保存", "Save")}
            </Button>
          </div>
        </form>
      }
    >
      <button
        type="button"
        className="timeout-trigger"
        aria-label={title}
        aria-expanded={open}
        title={title}
      >
        <ClockCircleOutlined />
        <span>{tr("等待", "Timers")}</span>
      </button>
    </Popover>
  );
}
