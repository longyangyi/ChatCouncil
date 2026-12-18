import * as React from "react";
import { sortBySequence } from "../../shared/workspace/instances.js";
import { ReloadOutlined, CloseOutlined } from "@ant-design/icons";
import { useLayout, chatRegistry, useChatStatus, presentation } from "../runtime/hub.js";
import { useCopy } from "../council/copy.js";
import { useAction } from "../hooks/useAction.js";
import { usePlatforms } from "../platforms/PlatformProvider.jsx";
import { PlatformLogo } from "../platforms/PlatformLogo.jsx";
import { usePlatformName } from "../platforms/names.js";
import { zoomTargets } from "../workspace/zoom.js";
import { watchLogin } from "../runtime/login-tracker.js";

function Pane({ chat, visible, zoom, span, status, order }) {
  const tr = useCopy();
  const layout = useLayout();
  const run = useAction();
  const { byId } = usePlatforms();
  const config = byId.get(chat.appId);
  const name = usePlatformName()(chat.appId).name;
  const id = chat.instanceId;
  const page = useChatStatus(id);
  const Page = presentation.PlatformPage;
  if (!config) return null;
  const refresh = () => chatRegistry.get(id)?.reload();
  const close = () => run(() => layout.removeChat(id));
  const login = !!page.gate || page.waiting || (!page.ready && page.error);
  return (
    <article
      className="platform-pane"
      data-instance-id={id}
      data-active={visible}
      data-zoom={zoom}
      inert={!visible ? "" : undefined}
      style={{ "--page-zoom": zoom / 100, order, gridColumn: "span " + span }}
    >
      <header className="pane-top">
        <PlatformLogo appId={chat.appId} name={name} />
        <h2>{name}</h2>
        {status === "busy" || status === "reading" ? (
          <span className="live-dot" aria-label={tr("回答中", "Writing")} />
        ) : null}
        <button
          type="button"
          className="icon-btn refresh-pane"
          title={tr("刷新", "Reload")}
          aria-label={tr("刷新 ", "Reload ") + name}
          onClick={refresh}
        >
          <ReloadOutlined />
        </button>
        <button
          type="button"
          className="icon-btn close-pane"
          title={tr("关闭", "Close")}
          aria-label={tr("关闭 ", "Close ") + name}
          onClick={close}
        >
          <CloseOutlined />
        </button>
      </header>
      <div className="pane-content">
        <React.Suspense fallback={<div className="pane-wait" />}>
          <Page
            instanceId={id}
            chatConfig={config}
            initialUrl={chat.initialUrl}
            visible={visible}
          />
        </React.Suspense>
        {login && chat.appId !== "ChatGLM" ? (
          <a
            className="signin"
            href={config.url}
            target="_blank"
            rel="noreferrer"
            onClick={() => watchLogin(id)}
          >
            {tr("登录", "Sign in")}
          </a>
        ) : null}
      </div>
    </article>
  );
}

export function Panes({ state, columns, preference, review }) {
  const tr = useCopy();
  const active = state.groups.flatMap((group) => group.chats);
  const parked = state.parked.flatMap((view) => view.groups.flatMap((group) => group.chats));
  const positions = new Map(active.map((chat, index) => [chat.instanceId, index]));
  const perRow = Math.max(1, Math.min(columns, active.length));
  const rows = Math.max(1, Math.ceil(active.length / perRow));
  const tail = active.length % perRow || perRow;
  const zoom = new Map(
    zoomTargets(state.groups, preference).map((target) => [target.instanceId, target.value]),
  );
  // 稳定的实例键使换行、缩放、切换对话都不重建网页。最后一行等分整行宽度。
  return (
    <div className="pane-grid" style={{ "--units": perRow * tail, "--rows": rows }}>
      {active.length === 0 && (
        <div className="no-panes">{tr("从左下角添加平台", "Add a platform below")}</div>
      )}
      {sortBySequence([...active, ...parked]).map((chat) => {
        const i = positions.get(chat.instanceId);
        return (
          <Pane
            key={chat.instanceId}
            chat={chat}
            visible={i !== undefined}
            order={i}
            span={i >= active.length - tail ? perRow : tail}
            zoom={zoom.get(chat.instanceId) ?? 100}
            status={review.entries.find((entry) => entry.id === chat.instanceId)?.state}
          />
        );
      })}
    </div>
  );
}
