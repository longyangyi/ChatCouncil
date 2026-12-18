import * as React from "react";

export function Countdown({ end }) {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [end]);
  return (
    <b className="countdown" role="timer">
      {Math.max(0, Math.ceil((end - now) / 1000))}
    </b>
  );
}
