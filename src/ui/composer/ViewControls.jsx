import * as React from "react";
import { Button, Popover } from "antd";
import {
  LayoutOutlined,
  ZoomInOutlined,
  MinusOutlined,
  PlusOutlined,
  DownOutlined,
  CheckOutlined,
} from "@ant-design/icons";
import { optionsStore, useLayoutState } from "../runtime/hub.js";
import { useOptions } from "../hooks/useOptions.js";
import { useAction } from "../hooks/useAction.js";
import { useCopy } from "../council/copy.js";
import { PlatformLogo } from "../platforms/PlatformLogo.jsx";
import { usePlatformName } from "../platforms/names.js";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  normalizeZoom,
  nextZoom,
  zoomTargets,
} from "../workspace/zoom.js";

function ColumnPicker({ mode, select }) {
  const tr = useCopy();
  return (
    <div className="column-picker">
      <div className="view-title">{tr("每行列数", "Columns per row")}</div>
      <button
        className="column-auto"
        data-columns="0"
        aria-pressed={!mode}
        onClick={() => select(0)}
      >
        {tr("根据窗口宽度自动排列", "Fit available width")}
        {!mode && <CheckOutlined />}
      </button>
      <div className="column-choices">
        {Array.from({ length: 5 }, (_, n) => n + 1).map((count) => (
          <button
            key={count}
            data-columns={count}
            aria-pressed={mode === count}
            onClick={() => select(count)}
          >
            <span
              className="column-glyph"
              style={{ gridTemplateColumns: "repeat(" + count + ", 1fr)" }}
            >
              {Array.from({ length: count }, (_, i) => (
                <i key={i} />
              ))}
            </span>
            {tr(count + " 列", count + " col")}
          </button>
        ))}
      </div>
    </div>
  );
}

function ZoomRow({ target, label, onChange }) {
  const tr = useCopy();
  const { value, appId, key } = target;
  return (
    <div className="zoom-row" data-target={key} data-app-id={appId}>
      <span className="zoom-name" title={label}>
        {appId && <PlatformLogo appId={appId} name={label} />}
        <span>{label}</span>
      </span>
      <div className="zoom-stepper">
        <button
          className="zoom-minus"
          disabled={value <= MIN_ZOOM}
          aria-label={tr("缩小 ", "Zoom out ") + label}
          onClick={() => onChange(key, value - ZOOM_STEP)}
        >
          <MinusOutlined />
        </button>
        <button
          className="zoom-value"
          title={tr("恢复 100%", "Reset to 100%")}
          aria-label={tr("还原 ", "Reset ") + label}
          onClick={() => onChange(key, 100)}
        >
          {value}%
        </button>
        <button
          className="zoom-plus"
          disabled={value >= MAX_ZOOM}
          aria-label={tr("放大 ", "Zoom in ") + label}
          onClick={() => onChange(key, value + ZOOM_STEP)}
        >
          <PlusOutlined />
        </button>
      </div>
    </div>
  );
}

function ZoomPicker({ targets, base, change }) {
  const tr = useCopy();
  const platformName = usePlatformName();
  return (
    <div className="zoom-picker">
      <div className="view-title">
        {tr("窗口缩放", "Panel zoom")}
        <Button type="link" size="small" onClick={() => change("all", 100)}>
          {tr("全部还原", "Reset all")}
        </Button>
      </div>
      <ZoomRow
        target={{ key: "all", value: base }}
        label={tr("全部窗口", "All windows")}
        onChange={change}
      />
      <div className="zoom-presets">
        {[60, 75, 85, 100, 125].map((value) => (
          <button
            key={value}
            aria-pressed={targets.every((t) => t.value === value)}
            onClick={() => change("all", value)}
          >
            {value}%
          </button>
        ))}
      </div>
      <div className="zoom-targets">
        {targets.map((target) => {
          const same = targets.filter((t) => t.appId === target.appId);
          const suffix = same.length > 1 ? " · " + (same.indexOf(target) + 1) : "";
          return (
            <ZoomRow
              key={target.instanceId}
              target={target}
              label={platformName(target.appId).name + suffix}
              onChange={change}
            />
          );
        })}
      </div>
    </div>
  );
}

export function ViewControls({ columns }) {
  const tr = useCopy();
  const runAction = useAction();
  const { options } = useOptions();
  const groups = useLayoutState((s) => s.groups);
  const [open, setOpen] = React.useState(null);
  const mode = options?.colMaxCount ?? 0;
  const pref = options?.windowZoom;
  const base = normalizeZoom(pref?.base);
  const targets = zoomTargets(groups, pref);
  const mixed = targets.some((target) => target.value !== targets[0]?.value);
  const zoomLabel = mixed ? tr("分别缩放", "Mixed") : (targets[0]?.value ?? base) + "%";
  const change = (key, value) =>
    runAction(() =>
      optionsStore.patch({ windowZoom: nextZoom(optionsStore.get()?.windowZoom, key, value) }),
    );
  const select = (colMaxCount) => {
    setOpen(null);
    runAction(() => optionsStore.patch({ colMaxCount }));
  };
  return (
    <div className="view-controls">
      <Popover
        trigger="click"
        placement="topLeft"
        open={open === "cols"}
        onOpenChange={(yes) => setOpen(yes ? "cols" : null)}
        content={<ColumnPicker mode={mode} select={select} />}
      >
        <Button
          className="column-trigger"
          type="text"
          aria-label={tr("每行列数", "Columns per row")}
          title={tr("每行列数", "Columns per row")}
        >
          <LayoutOutlined />
          <span>
            {mode
              ? tr(mode + " 列", mode + " col")
              : tr("自动 " + columns + " 列", "Auto · " + columns)}
          </span>
          <DownOutlined />
        </Button>
      </Popover>
      <Popover
        trigger="click"
        placement="topLeft"
        open={open === "zoom"}
        onOpenChange={(yes) => setOpen(yes ? "zoom" : null)}
        content={
          <ZoomPicker
            targets={targets}
            base={mixed ? base : (targets[0]?.value ?? base)}
            change={change}
          />
        }
      >
        <Button
          className="zoom-trigger"
          type="text"
          aria-label={tr("窗口缩放", "Panel zoom")}
          title={tr("窗口缩放", "Panel zoom")}
        >
          <ZoomInOutlined />
          <span>{zoomLabel}</span>
          <DownOutlined />
        </Button>
      </Popover>
    </div>
  );
}
