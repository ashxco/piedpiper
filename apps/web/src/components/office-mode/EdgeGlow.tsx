import { memo } from "react";

import type { EdgeOverscroll } from "./officeRenderer";

// Maps how far the user drags past an edge to a glow: it grows slowly and reaches its
// 80px maximum at about 300px of overscroll. Opacity follows the same curve.
const glowSize = (over: number) => Math.min(over * 0.27, 80);
const glowOpacity = (over: number) => Math.min((over * 0.27) / 80, 1) * 0.5;

const EDGES = [
  { edge: "top", className: "inset-x-0 top-0", direction: "to bottom", axis: "height" },
  { edge: "bottom", className: "inset-x-0 bottom-0", direction: "to top", axis: "height" },
  { edge: "left", className: "inset-y-0 left-0", direction: "to right", axis: "width" },
  { edge: "right", className: "inset-y-0 right-0", direction: "to left", axis: "width" },
] as const;

/** A red glow on each edge the user is dragging the office past. */
export const EdgeGlow = memo(function EdgeGlow({ overscroll }: { overscroll: EdgeOverscroll }) {
  return EDGES.map(({ edge, className, direction, axis }) =>
    overscroll[edge] > 0 ? (
      <div
        key={edge}
        aria-hidden="true"
        className={`pointer-events-none absolute z-[400000] ${className}`}
        style={{
          [axis]: glowSize(overscroll[edge]),
          opacity: glowOpacity(overscroll[edge]),
          background: `linear-gradient(${direction}, rgba(239,68,68,0.9), transparent)`,
        }}
      />
    ) : null,
  );
});
