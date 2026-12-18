import * as React from "react";
import { Button, Popover } from "antd";
import { PlusOutlined, CheckOutlined } from "@ant-design/icons";
import { useLayout, useLayoutState } from "../runtime/hub.js";
import { useCopy } from "../council/copy.js";
import { useAction } from "../hooks/useAction.js";
import { useOverlay } from "../hooks/useInteraction.js";
import { usePlatforms } from "../platforms/PlatformProvider.jsx";
import { PlatformLogo } from "../platforms/PlatformLogo.jsx";
import { usePlatformName } from "../platforms/names.js";
import { PLATFORM_IDS } from "../../shared/five.js";

export function PlatformPicker({ disabled = false }) {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef(null);
  const list = React.useRef(null);
  const layout = useLayout();
  const run = useAction();
  const setOverlay = useOverlay();
  const tr = useCopy();
  const name = usePlatformName();
  const { byId } = usePlatforms();
  const { groups, activePresetId } = useLayoutState((state) => state);
  const present = new Set(groups.flatMap((group) => group.chats.map((chat) => chat.appId)));
  const label = tr("添加平台", "Add platform");
  React.useEffect(() => setOverlay(open), [open, setOverlay]);
  React.useEffect(() => setOpen(false), [activePresetId]);
  React.useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      if (trigger.current?.matches(":focus-visible"))
        list.current?.querySelector("button:enabled")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const menu = (
    <div
      className="site-picker"
      ref={list}
      role="dialog"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      {PLATFORM_IDS.filter((id) => byId.has(id)).map((id) => {
        const added = present.has(id);
        const title = name(id).name;
        return (
          <button
            type="button"
            key={id}
            data-add-platform={id}
            aria-label={title}
            disabled={disabled || added}
            aria-pressed={added}
            onClick={() => {
              setOpen(false);
              run(() => layout.addGroup([id], activePresetId));
            }}
          >
            <PlatformLogo appId={id} name={title} />
            <span>{title}</span>
            {added ? <CheckOutlined /> : <PlusOutlined />}
          </button>
        );
      })}
    </div>
  );
  return (
    <Popover
      trigger="click"
      placement="topLeft"
      open={open}
      onOpenChange={setOpen}
      content={menu}
      destroyOnHidden
    >
      <Button
        type="text"
        className="picker-trigger add-window"
        ref={trigger}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
      >
        <PlusOutlined />
        <span className="picker-label">{label}</span>
      </Button>
    </Popover>
  );
}
