import { useEffect, useRef, type PointerEvent } from "react";
import type { PlatformInputAdapter } from "../engine/inputAdapter";

interface Props {
  input: PlatformInputAdapter;
  canConfirm: boolean;
  hasDoc: boolean;
}

export function TouchControls({ input, canConfirm, hasDoc }: Props) {
  const finger = useRef<number | null>(null);
  const knob = useRef<HTMLSpanElement>(null);
  useEffect(() => () => input.clearTouch(), [input]);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (finger.current !== event.pointerId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - rect.left - rect.width / 2;
    const dy = event.clientY - rect.top - rect.height / 2;
    const radius = rect.width * 0.32;
    const length = Math.max(radius, Math.hypot(dx, dy));
    const x = dx / length;
    const y = dy / length;
    input.stick(x, -y);
    if (knob.current) knob.current.style.transform = `translate(${x * radius}px, ${y * radius}px)`;
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (finger.current !== event.pointerId) return;
    finger.current = null;
    input.stick(0, 0);
    if (knob.current) knob.current.style.transform = "";
  }

  function hold(action: "interact" | "sabotage") {
    function end(event: PointerEvent<HTMLButtonElement>) {
      if (event.currentTarget.dataset.finger !== String(event.pointerId)) return;
      delete event.currentTarget.dataset.finger;
      input.action(action, false);
    }
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || event.currentTarget.dataset.finger) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.finger = String(event.pointerId);
        input.action(action);
      },
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    };
  }

  return (
    <div className="touch-controls" onContextMenu={e => e.preventDefault()}>
      <div className="touch-stick" aria-label="Yürü" role="group"
        onPointerDown={event => {
          if (finger.current !== null || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          finger.current = event.pointerId;
          move(event);
        }}
        onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
        <span ref={knob} />
      </div>
      <div className="touch-actions">
        {canConfirm && <button className="touch-confirm" onClick={() => input.action("confirmHearing")}>ONAYLA<span className="touch-kbd"> [G]</span></button>}
        <button className="touch-doc" disabled={!hasDoc} onClick={() => input.action("toggleDoc")}>HEDEF<span className="touch-kbd"> [B]</span></button>
        <button className="touch-sensor" onClick={() => input.action("toggleSensor")}>KAYITLAR<span className="touch-kbd"> [L]</span></button>
        <button className="touch-repair" {...hold("interact")}>TAMİR / İT<span className="touch-kbd"> [E]</span></button>
        <button className="touch-sabotage" {...hold("sabotage")}>SABOTAJ<span className="touch-kbd"> [F]</span></button>
      </div>
    </div>
  );
}
