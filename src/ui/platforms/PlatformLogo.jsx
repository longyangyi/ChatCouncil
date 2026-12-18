import * as React from "react";
import { getPlatformLogo, platformInitial, requiresLightBackground } from "./logos.js";

export const DarkModeContext = React.createContext(false);
export function PlatformLogo({ appId, name, className }) {
  const logoUrl = getPlatformLogo(appId, React.useContext(DarkModeContext));
  const logoClass = ["platform-logo", className].filter(Boolean).join(" ");
  if (logoUrl)
    return (
      <img
        className={logoClass}
        data-platform-id={appId}
        data-logo-background={requiresLightBackground(appId) ? "light" : undefined}
        alt={""}
        draggable={false}
        src={logoUrl}
      />
    );
  const initial = platformInitial(name);
  return initial ? (
    <span className={`${logoClass} platform-mark`} data-platform-id={appId} aria-hidden={true}>
      {initial}
    </span>
  ) : null;
}
export function PlatformChoice({ appId, name }) {
  return (
    <span className="platform-choice">
      <PlatformLogo appId={appId} name={name} />
      <span>{name}</span>
    </span>
  );
}
