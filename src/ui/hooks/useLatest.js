import * as React from "react";
export function useLatest(value) {
  const ref = React.useRef(value);
  ref.current = value;
  return ref;
}
