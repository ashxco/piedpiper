import { ArrowRightLeftIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { memo, useEffect, useRef } from "react";

import { parseNpcCharacter } from "../../lib/npcIdentity";
import { compareByProminence } from "../../lib/npcProminence";
import { cn } from "../../lib/utils";
import { TIER_2, TIER_3, TIER_4, TIER_5, TIER_6, TIER_7 } from "./npcCharacters";
import { characterStillUrl } from "./officeCast";
import { SwapPicker } from "./SwapPicker";

/** What the card shows: a line said by an NPC or an agent the user clicked. */
export interface OfficeQuote {
  kind: "npc" | "agent";
  /** The NPC or seat it belongs to. */
  bubbleId: string;
  characterFile: string;
  lineIndex: number;
  line: string;
  agentName?: string;
}

const SHOW_ORDER: Readonly<Record<string, number>> = { sv: 0, tech: 1 };
const CORE_CHARS = [...TIER_2, ...TIER_3].toSorted((a, b) => {
  const orderDiff =
    (SHOW_ORDER[parseNpcCharacter(a)?.show ?? ""] ?? 9) -
    (SHOW_ORDER[parseNpcCharacter(b)?.show ?? ""] ?? 9);
  return orderDiff !== 0 ? orderDiff : compareByProminence(a, b);
});
const EXTENDED_CHARS = [...TIER_4, ...TIER_5, ...TIER_6, ...TIER_7];

const ICON_BUTTON =
  "flex cursor-pointer p-0.5 text-white/35 transition-colors hover:text-white focus-visible:text-white";

/**
 * The floating card at the bottom of the office. It keeps showing the last quote while it
 * slides away, so closing does not blank it mid-animation; for an NPC it can turn into a
 * character picker.
 */
export const OfficeQuoteCard = memo(function OfficeQuoteCard({
  quote,
  open,
  mode,
  onShiftLine,
  onClose,
  onModeChange,
  onSwap,
}: {
  quote: OfficeQuote | null;
  open: boolean;
  mode: "quote" | "swap";
  onShiftLine: (delta: number) => void;
  onClose: () => void;
  onModeChange: (mode: "quote" | "swap") => void;
  onSwap: (npcId: string, characterFile: string) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const npc = quote?.kind === "npc" ? parseNpcCharacter(quote.characterFile) : null;
  const swapping = mode === "swap" && quote?.kind === "npc";
  // Opening the card moves focus to it, so Escape and Tab work from there. Switching to or from
  // the picker removes the focused button, so focus comes back to the card instead of the page.
  useEffect(() => {
    const card = cardRef.current;
    if (open && card && !card.contains(document.activeElement)) {
      card.focus({ preventScroll: true });
    }
  }, [open, swapping]);
  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={npc?.shortName ?? quote?.agentName ?? "Quote"}
      tabIndex={-1}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        if (swapping) onModeChange("quote");
        else onClose();
      }}
      className={cn(
        "absolute bottom-6 left-1/2 z-[200000] flex w-[min(600px,calc(100%-48px))] flex-col overflow-hidden rounded-2xl border border-white/8 bg-black/55 shadow-[0_8px_32px_rgba(0,0,0,0.3)] outline-none backdrop-blur-[40px] transition-[translate,opacity] duration-300 ease-[cubic-bezier(0.4,0,0.2,1)]",
        open ? "opacity-100" : "pointer-events-none opacity-0",
        swapping ? "min-h-100" : "min-h-40",
      )}
      // One translate for both axes: centred across, and slid below the frame when closed.
      style={{ translate: open ? "-50% 0" : "-50% calc(100% + 40px)" }}
    >
      {quote && !swapping ? (
        <div className="flex flex-1 flex-col justify-center gap-3.5 px-6 py-4">
          <div className="absolute top-3 right-4 flex items-center gap-1">
            <button
              type="button"
              aria-label="Previous line"
              className={ICON_BUTTON}
              onClick={(e) => {
                e.stopPropagation();
                onShiftLine(-1);
              }}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <button
              type="button"
              aria-label="Next line"
              className={ICON_BUTTON}
              onClick={(e) => {
                e.stopPropagation();
                onShiftLine(1);
              }}
            >
              <ChevronRightIcon size={16} />
            </button>
            <button
              type="button"
              aria-label="Close"
              className={cn(ICON_BUTTON, "ml-1")}
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
            >
              <XIcon size={14} />
            </button>
          </div>
          <div className="flex items-center gap-5">
            <img
              src={characterStillUrl(quote.kind, quote.characterFile)}
              alt=""
              draggable={false}
              className="h-24 w-auto max-w-none shrink-0"
            />
            <div className="flex flex-1 flex-col gap-2.5">
              {npc || quote.agentName ? (
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] tracking-[0.02em] text-white/50">
                    {npc?.shortName ?? quote.agentName}
                  </span>
                  {quote.kind === "npc" ? (
                    <button
                      type="button"
                      aria-label="Swap character"
                      title="Swap character"
                      className="flex cursor-pointer p-0.5 text-white/30 transition-colors hover:text-white/70"
                      onClick={(e) => {
                        e.stopPropagation();
                        onModeChange("swap");
                      }}
                    >
                      <ArrowRightLeftIcon size={12} />
                    </button>
                  ) : null}
                </div>
              ) : null}
              <p className="m-0 text-base leading-normal font-medium text-white">{quote.line}</p>
            </div>
          </div>
        </div>
      ) : null}
      {quote && swapping ? (
        <SwapPicker
          currentCharFile={quote.characterFile}
          coreChars={CORE_CHARS}
          extendedChars={EXTENDED_CHARS}
          onSelect={(charId) => {
            onSwap(quote.bubbleId, charId);
            onModeChange("quote");
          }}
          onClose={() => onModeChange("quote")}
        />
      ) : null}
    </div>
  );
});
