import { ClockIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "../../lib/utils";

/** Hours as a 24-hour clock, e.g. 9.5 → "09:30". */
export function formatHour(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const whole = Math.floor(h);
  const minutes = Math.round((h - whole) * 60) % 60;
  return `${String(whole).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

// Drawn over the painted office in either theme, so the controls keep their own dark glass.
const PILL =
  "flex items-center gap-0.5 rounded-full border border-white/15 bg-black/30 p-1 text-white/85 backdrop-blur-sm";
const ROUND_BUTTON =
  "flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-white/8 focus-visible:bg-white/8 focus-visible:outline-none";

/** The office's top-right controls: the time of day, and zoom. */
export const OfficeHud = memo(function OfficeHud({
  hour,
  followingRealTime,
  zoom,
  onHourChange,
  onUseRealTime,
  onZoomBy,
  onResetZoom,
}: {
  hour: number;
  followingRealTime: boolean;
  zoom: number;
  onHourChange: (hour: number) => void;
  onUseRealTime: () => void;
  onZoomBy: (delta: number) => void;
  onResetZoom: () => void;
}) {
  return (
    <div
      // Clears the native window buttons on Windows and Linux.
      className="absolute top-4 right-4 z-[9999999] flex items-center gap-2 wco:right-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)]"
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      <div className={cn(PILL, "gap-1.5 pl-3")}>
        <span className="min-w-[38px] text-xs font-semibold tabular-nums">{formatHour(hour)}</span>
        <input
          type="range"
          min={0}
          max={24}
          step={0.25}
          value={hour}
          onChange={(e) => onHourChange(Number(e.target.value))}
          aria-label="Time of day"
          className="w-[110px] cursor-pointer accent-[#ffc777]"
        />
        <button
          type="button"
          onClick={onUseRealTime}
          aria-label="Use the real time"
          aria-pressed={followingRealTime}
          title="Use the real time"
          className={cn(ROUND_BUTTON, followingRealTime && "bg-[#ffc777]/35 hover:bg-[#ffc777]/45")}
        >
          <ClockIcon size={14} />
        </button>
      </div>
      <div className={PILL}>
        <button
          type="button"
          onClick={() => onZoomBy(-0.1)}
          aria-label="Zoom out"
          className={cn(ROUND_BUTTON, "text-base font-light")}
        >
          −
        </button>
        <button
          type="button"
          onClick={onResetZoom}
          aria-label="Reset zoom"
          className="h-7 min-w-[46px] cursor-pointer rounded-full px-2.5 text-xs font-semibold tabular-nums transition-colors hover:bg-white/8 focus-visible:bg-white/8 focus-visible:outline-none"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => onZoomBy(0.1)}
          aria-label="Zoom in"
          className={cn(ROUND_BUTTON, "text-[15px] font-light")}
        >
          +
        </button>
      </div>
    </div>
  );
});
