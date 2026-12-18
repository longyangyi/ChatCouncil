import { useTranslation } from "react-i18next";
import * as React from "react";
import { LayoutConflictError, LayoutReloadRequiredError } from "../stores/layout-helpers.js";
import { tracker } from "../../shared/hub.js";
import { message } from "antd";
import { ConversationConflictError } from "../stores/conversations.js";

// 多个窗口可能同时编辑同一份数据。必须刷新时，由工作区单独显示刷新提示。
export function useAction() {
  const { t } = useTranslation();
  return React.useCallback(
    (action) => {
      Promise.resolve()
        .then(action)
        .catch((error) => {
          if (error instanceof LayoutReloadRequiredError) return;
          tracker.error(error instanceof Error ? error : new Error(String(error)), "page");
          const key =
            error instanceof ConversationConflictError
              ? "conversations.saveFailed"
              : error instanceof LayoutConflictError
                ? "layout.changedElsewhere"
                : "appError.unknown";
          message.error(t(key));
        });
    },
    [t],
  );
}
