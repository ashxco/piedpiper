import { XIcon } from "lucide-react";
import { memo, useRef, useState } from "react";

import { parseNpcCharacter } from "../../lib/npcIdentity";
import { cn } from "../../lib/utils";
import { characterStillUrl } from "./officeCast";

/** The character grid an NPC can be swapped for, in Core and Extended tabs. */
export const SwapPicker = memo(function SwapPicker({
  currentCharFile,
  coreChars,
  extendedChars,
  onSelect,
  onClose,
}: {
  currentCharFile: string;
  coreChars: readonly string[];
  extendedChars: readonly string[];
  onSelect: (charId: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"core" | "extended">("core");
  const gridRef = useRef<HTMLDivElement>(null);
  const chars = tab === "core" ? coreChars : extendedChars;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-4 py-3">
      <div className="flex items-center justify-between">
        <div className="flex gap-0.5 rounded-full bg-white/6 p-0.5">
          {(["core", "extended"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setTab(t);
                gridRef.current?.scrollTo(0, 0);
              }}
              className={cn(
                "cursor-pointer rounded-full px-3 py-1 text-[11px] font-medium transition-colors",
                tab === t ? "bg-white/12 text-white/90" : "text-white/40 hover:text-white/70",
              )}
            >
              {t === "core" ? "Core" : "Extended"}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label="Close character picker"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="flex cursor-pointer p-0.5 text-white/40 transition-colors hover:text-white"
        >
          <XIcon size={14} />
        </button>
      </div>
      <div
        ref={gridRef}
        onClick={(e) => e.stopPropagation()}
        className="grid max-h-80 flex-1 grid-cols-4 gap-1 overflow-y-auto"
      >
        {chars.map((charId) => (
          <button
            key={charId}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(charId);
            }}
            className={cn(
              "flex cursor-pointer flex-col items-center gap-[3px] rounded-lg px-1 py-1.5 transition-colors hover:bg-white/8",
              currentCharFile === charId && "bg-white/10",
            )}
          >
            <img
              src={characterStillUrl("npc", charId)}
              alt=""
              draggable={false}
              className="h-10 w-auto"
            />
            <span className="max-w-[70px] truncate text-center text-[9px] leading-tight text-white/45">
              {parseNpcCharacter(charId)?.shortName ?? ""}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
});
