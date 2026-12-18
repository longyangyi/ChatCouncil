import { useTranslation } from "react-i18next";
import * as React from "react";

export function parsePlatformName(label) {
  const parts = label.split("/");
  return parts.length === 1
    ? {
        company: "",
        name: parts[0].trim(),
      }
    : {
        company: parts[0].trim(),
        name: parts[1].trim(),
      };
}
export function usePlatformName() {
  const { t: translate } = useTranslation();
  return React.useCallback(
    (platformId) =>
      parsePlatformName(
        translate(platformId, {
          ns: "chatApp",
        }),
      ),
    [translate],
  );
}
