import * as React from "react";
import { useTranslation } from "react-i18next";
import { Button, Dropdown, Input, Modal, Popover } from "antd";
import {
  DeleteOutlined,
  EditOutlined,
  MessageOutlined,
  MoreOutlined,
  PlusOutlined,
  CheckOutlined,
} from "@ant-design/icons";
import { conversationStore, useLayout, useLayoutState } from "../runtime/hub.js";
import { CONVERSATION_PREFIX } from "../../shared/hub.js";
import { savedPresets } from "../stores/layout-helpers.js";
import { useOptions } from "../hooks/useOptions.js";
import { useIsBusy } from "../hooks/useTasks.js";
import { useOverlay } from "../hooks/useInteraction.js";
import { useAction } from "../hooks/useAction.js";
import { requestComposerFocus } from "../composer/navigation.js";
import { conversationName } from "./conversationNames.js";

// 站点通过单页路由更新会话链接，不一定触发 iframe 的 load 事件。已保存的旧对话
// 仍由 Workspace 同步，这里只为普通布局采集本地链接。
function useConversationLinks(layout, state) {
  React.useEffect(() => {
    if (state.conversation || !state.activePresetId) return;
    let cancelled = false;
    let timer;
    async function capture() {
      clearTimeout(timer);
      await layout.captureConversationLinks();
      if (!cancelled && !document.hidden) timer = setTimeout(capture, 1800);
    }
    void capture();
    document.addEventListener("visibilitychange", capture);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", capture);
    };
  }, [layout, state.activePresetId, state.groups, state.activeChats, state.conversation]);
}

function ConversationRow({ row, current, disabled, open, onMenu, onSelect, onAction }) {
  const { t } = useTranslation();
  return (
    <Dropdown
      trigger={["contextMenu"]}
      placement="bottomRight"
      disabled={disabled}
      open={open}
      onOpenChange={onMenu}
      menu={{
        items: [
          { key: "rename", icon: <EditOutlined />, label: t("conversations.renameAction") },
          {
            key: "delete",
            danger: true,
            icon: <DeleteOutlined />,
            label: t("conversations.deleteAction"),
          },
        ],
        onClick: ({ key }) => onAction(key),
      }}
    >
      <li className={"workspace-item" + (current ? " is-selected" : "")} data-open={open}>
        <button
          type="button"
          className="workspace-select"
          aria-label={row.title}
          title={row.title}
          aria-current={current ? "page" : undefined}
          disabled={disabled}
          onClick={onSelect}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              onMenu(true);
            }
          }}
        >
          {current ? <CheckOutlined /> : <MessageOutlined />}
          <span>{row.title}</span>
        </button>
        <button
          type="button"
          className="workspace-item-actions"
          aria-label={t("conversations.actions")}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => onMenu(!open)}
        >
          <MoreOutlined rotate={90} />
        </button>
      </li>
    </Dropdown>
  );
}

// 即使浮层关闭也保持本地地址同步。切换会话只操作布局，不销毁已保活的平台页面。
export function ConversationPicker({ disabled: locked = false }) {
  const { t } = useTranslation();
  const { locale } = useOptions();
  const zh = locale === "zh-CN";
  const layout = useLayout();
  const state = useLayoutState((current) => current);
  const records = React.useSyncExternalStore(
    conversationStore.subscribe,
    conversationStore.getState,
  );
  useConversationLinks(layout, state);

  const runAction = useAction();
  const setOverlay = useOverlay();
  const busy = useIsBusy();
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef(null);
  const list = React.useRef(null);
  const [menuId, setMenuId] = React.useState();
  const [dialog, setDialog] = React.useState();
  const [name, setName] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const disabled = busy || locked || saving;

  // 旧版本的普通空间和单独保存的对话共用一个列表，各自继续使用原存储和版本号。
  const rows = [
    ...savedPresets(state).map((preset) => ({
      id: preset.id,
      title: conversationName(preset, locale),
    })),
    ...records.map((record) => ({
      id: CONVERSATION_PREFIX + record.id,
      title: record.name,
      record,
    })),
  ];
  const active = rows.find((row) => state.activePresetId === row.id);
  const label = zh ? "对话" : locale === "zh-TW" ? "對話" : "Chats";
  const changeOpen = (value) => {
    if (!value) setMenuId(undefined);
    setOpen(value);
  };
  React.useEffect(() => setOverlay(open || !!dialog), [open, dialog, setOverlay]);
  React.useEffect(() => changeOpen(false), [state.activePresetId]);
  React.useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const selected = list.current?.querySelector('[aria-current="page"]');
      selected?.scrollIntoView({ block: "nearest" });
      if (trigger.current?.matches(":focus-visible")) selected?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  function perform(action) {
    setSaving(true);
    runAction(async () => {
      try {
        await action();
      } finally {
        setSaving(false);
      }
    });
  }
  function navigate(row) {
    changeOpen(false);
    if (row?.id === state.activePresetId) return;
    const focus = requestComposerFocus();
    perform(async () => {
      if (!row) await layout.createConversation();
      else if (row.record) await layout.openConversation(row.record);
      else await layout.switchPreset(row.id);
      focus();
    });
  }
  function edit(row, action) {
    changeOpen(false);
    setName(row.title);
    setDialog({ row, action });
  }
  const deleting = dialog?.action === "delete";
  const title = name.trim();
  const duplicate =
    dialog && !deleting && rows.some((row) => row.id !== dialog.row.id && row.title === title);
  const limit = dialog?.row.record ? 80 : 30;
  function confirm() {
    if (!dialog || saving || (!deleting && (!title || duplicate))) return;
    const { row, action } = dialog;
    perform(async () => {
      if (row.record) {
        await conversationStore.mutate({
          type: action,
          id: row.record.id,
          expectedRevision: row.record.revision,
          ...(deleting ? {} : { name: title }),
        });
        if (deleting) await layout.removeConversation(row.record.id);
      } else if (deleting) await layout.deletePreset(row.id);
      else await layout.updatePreset(row.id, { name: title });
      setDialog(undefined);
    });
  }

  const newLabel = zh ? "新建对话" : t("header.newChatButton");
  const renameLabel = t("conversations.renameAction");
  const deleteLabel = t("conversations.deleteAction");
  const content = (
    <div
      className="conversation-picker"
      role="dialog"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || menuId) return;
        changeOpen(false);
        trigger.current?.focus();
      }}
    >
      <button
        type="button"
        className="workspace-new-chat"
        disabled={disabled}
        aria-label={newLabel}
        onClick={() => navigate()}
      >
        <PlusOutlined /> {newLabel}
      </button>
      <ul ref={list}>
        {rows.map((row) => (
          <ConversationRow
            key={row.id}
            row={row}
            current={row.id === state.activePresetId}
            disabled={disabled}
            open={menuId === row.id}
            onMenu={(next) =>
              setMenuId((previous) => (next ? row.id : previous === row.id ? undefined : previous))
            }
            onSelect={() => navigate(row)}
            onAction={(action) => edit(row, action)}
          />
        ))}
      </ul>
    </div>
  );

  return (
    <>
      <Popover
        trigger="click"
        placement="topLeft"
        open={open}
        onOpenChange={changeOpen}
        content={content}
        destroyOnHidden
      >
        <Button
          type="text"
          className="picker-trigger conversation-trigger"
          ref={trigger}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={active ? label + " · " + active.title : label}
        >
          <MessageOutlined />
          <span className="picker-label">{label}</span>
        </Button>
      </Popover>
      <Modal
        open={!!dialog}
        width={388}
        destroyOnHidden
        title={
          deleting
            ? zh
              ? "删除对话？"
              : t("conversations.delete")
            : zh
              ? "重命名对话"
              : renameLabel
        }
        okText={deleting ? deleteLabel : t("workspace.save")}
        cancelText={t("workspace.cancel")}
        okButtonProps={{ danger: deleting, disabled: !deleting && (!title || !!duplicate) }}
        confirmLoading={saving}
        onOk={confirm}
        onCancel={() => !saving && setDialog(undefined)}
      >
        {deleting ? (
          <div className="sidebar-delete-confirm">
            <strong>{dialog.row.title}</strong>
            <p>{t("conversations.deleteConfirm")}</p>
          </div>
        ) : (
          <>
            <Input
              autoFocus
              aria-label={t("conversations.name")}
              value={name}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(Array.from(event.target.value).slice(0, limit).join(""))}
              onPressEnter={(event) => {
                if (!event.nativeEvent.isComposing) confirm();
              }}
              disabled={saving}
              status={duplicate ? "error" : undefined}
              placeholder={t("conversations.namePlaceholder")}
            />
            {duplicate && (
              <div role="alert" className="sidebar-name-error">
                {zh ? "已有同名对话，请换一个名称。" : t("workspace.nameTaken")}
              </div>
            )}
          </>
        )}
      </Modal>
    </>
  );
}
