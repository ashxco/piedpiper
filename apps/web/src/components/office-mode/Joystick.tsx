import { MoveIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const JOYSTICK_RADIUS = 28;
const KNOB_RADIUS = 14;
/** Pan speed at full tilt, in CSS pixels per second, so it is the same at any frame rate. */
const MAX_PAN_SPEED = 720;

/**
 * Floating circular joystick that pans the office.
 *
 * The user drags the inner knob away from center; the displacement is
 * mapped to a continuous pan velocity (px/second) applied via rAF while dragging.
 * Releasing the knob snaps it back and stops the pan. It is for touch and mouse;
 * the office canvas pans with the arrow keys, so it is hidden from assistive tech.
 */
export function Joystick({ onPan }: { onPan: (dx: number, dy: number) => void }) {
  const baseRef = useRef<HTMLDivElement>(null);
  const [knobOffset, setKnobOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const velocityRef = useRef({ dx: 0, dy: 0 });

  // The pan loop runs only while the knob is held.
  useEffect(() => {
    if (!dragging) return;
    let handle = 0;
    let last = performance.now();
    const tick = (now: number) => {
      // Capped, so a stalled tab does not jump the camera when it resumes.
      const seconds = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const { dx, dy } = velocityRef.current;
      if (dx !== 0 || dy !== 0) onPan(dx * seconds, dy * seconds);
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [dragging, onPan]);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    const base = baseRef.current;
    if (!base) return;
    base.setPointerCapture(e.pointerId);
    setDragging(true);
  }, []);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!dragging || !baseRef.current) return;
      const rect = baseRef.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = e.clientX - cx;
      let dy = e.clientY - cy;

      // Clamp to circle
      const dist = Math.sqrt(dx * dx + dy * dy);
      const maxDist = JOYSTICK_RADIUS - KNOB_RADIUS / 2;
      if (dist > maxDist) {
        dx = (dx / dist) * maxDist;
        dy = (dy / dist) * maxDist;
      }

      setKnobOffset({ x: dx, y: dy });

      // Map displacement to pan velocity
      const normX = dx / maxDist;
      const normY = dy / maxDist;
      velocityRef.current = {
        dx: normX * MAX_PAN_SPEED,
        dy: normY * MAX_PAN_SPEED,
      };
    },
    [dragging],
  );

  const handlePointerUp = useCallback(() => {
    setDragging(false);
    setKnobOffset({ x: 0, y: 0 });
    velocityRef.current = { dx: 0, dy: 0 };
  }, []);

  return (
    <div
      ref={baseRef}
      aria-hidden="true"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      style={{
        position: "absolute",
        bottom: 20,
        right: 20,
        zIndex: 999999,
        width: JOYSTICK_RADIUS * 2,
        height: JOYSTICK_RADIUS * 2,
        borderRadius: "50%",
        backgroundColor: "rgba(0,0,0,0.3)",
        border: "1px solid rgba(255,255,255,0.15)",
        backdropFilter: "blur(8px)",
        cursor: "grab",
        touchAction: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: KNOB_RADIUS * 2,
          height: KNOB_RADIUS * 2,
          borderRadius: "50%",
          backgroundColor: "rgba(255,255,255,0.5)",
          border: "1px solid rgba(255,255,255,0.3)",
          transform: `translate(${knobOffset.x}px, ${knobOffset.y}px)`,
          transition: dragging ? "none" : "transform 0.15s ease-out",
          pointerEvents: "none",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <MoveIcon size={14} color="rgba(0,0,0,0.5)" />
      </div>
    </div>
  );
}
