import { memo, useEffect, useRef } from "react";

import { usePrefersReducedMotion } from "~/lib/prefersReducedMotion";
import { twinkleAt, twinkleDots, twinkleSeed } from "~/lib/twinkle";
import { cn } from "~/lib/utils";

const GRID = 3;
/** A twinkle this slow reads the same at 30 frames a second. */
const FRAME_MS = 1000 / 30;
/** A dot's opacity at rest and at its brightest. */
const REST = 0.4;
const PEAK = 1;
/** The moment the still mark shows under Reduce Motion. */
const STILL_AT = 3;

// Every mark on screen shares one animation loop, which stops when the last one goes.
const painters = new Set<(seconds: number) => void>();
let loopHandle = 0;
let lastPaintAt = 0;

function loop(now: number): void {
  loopHandle = requestAnimationFrame(loop);
  if (now - lastPaintAt < FRAME_MS) return;
  lastPaintAt = now;
  for (const paint of painters) paint(now / 1000);
}

function addPainter(paint: (seconds: number) => void): () => void {
  painters.add(paint);
  if (painters.size === 1) loopHandle = requestAnimationFrame(loop);
  return () => {
    painters.delete(paint);
    if (painters.size === 0) cancelAnimationFrame(loopHandle);
  };
}

/**
 * The mark that something is working: a 3×3 cluster of dots that twinkle, each on
 * its own time. Drawn in the current text colour, and held still under Reduce Motion.
 */
export const WorkingMark = memo(function WorkingMark({
  seedKey = "",
  size = 13,
  className,
}: {
  /** Varies the twinkle, so two marks side by side do not blink in step. */
  seedKey?: string;
  /** Width and height in CSS pixels. */
  size?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduceMotion = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const scale = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(size * scale);
    canvas.height = Math.round(size * scale);
    const dots = twinkleDots(GRID, GRID, twinkleSeed(seedKey));
    const cell = canvas.width / GRID;
    const paint = (seconds: number) => {
      g.clearRect(0, 0, canvas.width, canvas.height);
      // Read each frame: the colour follows the theme and hover states around the mark.
      g.fillStyle = getComputedStyle(canvas).color;
      dots.forEach((dot, k) => {
        const lit = twinkleAt(dot, seconds);
        g.globalAlpha = REST + (PEAK - REST) * lit;
        // Dots are big for so small a grid, so the still cluster reads as a mark, not a speck.
        const radius = cell * (0.045 + 0.085 * lit) * 3;
        g.beginPath();
        g.arc(
          ((k % GRID) + 0.5) * cell,
          (Math.floor(k / GRID) + 0.5) * cell,
          radius,
          0,
          Math.PI * 2,
        );
        g.fill();
      });
    };
    if (reduceMotion) {
      paint(STILL_AT);
      return;
    }
    paint(performance.now() / 1000);
    return addPainter(paint);
  }, [reduceMotion, seedKey, size]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={cn("shrink-0", className)}
      style={{ width: size, height: size }}
    />
  );
});
