import type { ThreadId } from "@piedpiper/contracts";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useUiStateStore } from "../../uiStateStore";
import { AGENT_LINES } from "./agentLines";
import { CHARACTER_LINES } from "./characterLines";
import { EdgeGlow } from "./EdgeGlow";
import { Joystick } from "./Joystick";
import {
  assignOfficeSeats,
  castOfficeNpcs,
  parseNpcSwaps,
  toOfficeAgents,
  viewportTileCount,
  type OfficeProjectThreads,
} from "./officeCast";
import { useOfficeHoverStore } from "./officeHoverStore";
import { OfficeHud } from "./OfficeHud";
import { OfficeQuoteCard, type OfficeQuote } from "./OfficeQuoteCard";
import {
  MAX_ZOOM,
  MIN_OFFICE_HEIGHT,
  MIN_ZOOM,
  OfficeRenderer,
  type EdgeOverscroll,
} from "./officeRenderer";

const ZOOM_KEY = "office-mode-zoom";
const NPC_SWAPS_KEY = "office-mode-npc-swaps";
const NO_OVERSCROLL: EdgeOverscroll = { left: 0, right: 0, top: 0, bottom: 0 };

function loadZoom(): number {
  if (typeof window === "undefined") return 1;
  const stored = window.localStorage.getItem(ZOOM_KEY);
  const parsed = stored ? Number.parseFloat(stored) : 1;
  return Number.isFinite(parsed) && parsed >= MIN_ZOOM && parsed <= MAX_ZOOM ? parsed : 1;
}

function loadNpcSwaps(): Record<string, string> {
  try {
    return parseNpcSwaps(window.localStorage.getItem(NPC_SWAPS_KEY));
  } catch {
    // Storage itself can be unavailable (private mode, blocked cookies).
    return {};
  }
}

function hourOfDay(): number {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
}

function randomIndex(length: number): number {
  return Math.floor(Math.random() * length);
}

function linesFor(quote: Pick<OfficeQuote, "kind" | "characterFile">): readonly string[] {
  return (quote.kind === "agent" ? AGENT_LINES : CHARACTER_LINES[quote.characterFile]) ?? [];
}

/** The card's quote, kept after it closes so it can slide away showing it. */
interface QuoteCardState {
  quote: OfficeQuote | null;
  open: boolean;
}

/** Clicking whoever the open card already shows closes it; anyone else opens it on them. */
function toggleQuote(state: QuoteCardState, next: OfficeQuote): QuoteCardState {
  const same =
    state.open && state.quote?.kind === next.kind && state.quote.bubbleId === next.bubbleId;
  return same ? { ...state, open: false } : { quote: next, open: true };
}

export const OfficeMode = memo(function OfficeMode({
  projectThreads,
}: {
  projectThreads: ReadonlyArray<OfficeProjectThreads>;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<OfficeRenderer | null>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number>(loadZoom);
  const zoomBy = useCallback((delta: number) => {
    setZoom((prev) =>
      Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((prev + delta) * 100) / 100)),
    );
  }, []);
  const resetZoom = useCallback(() => setZoom(1), []);
  // The time of day the office is shown in; null follows the real clock.
  const [chosenHour, setChosenHour] = useState<number | null>(null);
  const [realHour, setRealHour] = useState(hourOfDay);
  useEffect(() => {
    const id = setInterval(() => setRealHour(hourOfDay()), 20_000);
    return () => clearInterval(id);
  }, []);
  const useRealTime = useCallback(() => setChosenHour(null), []);
  const [npcSwaps, setNpcSwaps] = useState<Record<string, string>>(loadNpcSwaps);
  const setHoveredThreadId = useOfficeHoverStore((s) => s.setHoveredThreadId);
  const threadLastVisitedAtById = useUiStateStore((s) => s.threadLastVisitedAtById);
  // Rotates what working agents say they are doing.
  const [workingTick, setWorkingTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setWorkingTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  const [overscroll, setOverscroll] = useState<EdgeOverscroll>(NO_OVERSCROLL);
  const [card, setCard] = useState<QuoteCardState>({ quote: null, open: false });
  const [cardMode, setCardMode] = useState<"quote" | "swap">("quote");
  const [artReady, setArtReady] = useState(false);
  // Who the keyboard last picked, read out by screen readers.
  const [announcement, setAnnouncement] = useState("");

  const handleNpcClick = useCallback((npcId: string, characterFile: string) => {
    const lines = CHARACTER_LINES[characterFile];
    if (!lines || lines.length === 0) return;
    const lineIndex = randomIndex(lines.length);
    setCardMode("quote");
    setCard((state) =>
      toggleQuote(state, {
        kind: "npc",
        bubbleId: npcId,
        characterFile,
        lineIndex,
        line: lines[lineIndex]!,
      }),
    );
  }, []);

  const handleAgentClick = useCallback((seatId: string, character: string, agentName: string) => {
    if (AGENT_LINES.length === 0) return;
    const lineIndex = randomIndex(AGENT_LINES.length);
    setCardMode("quote");
    setCard((state) =>
      toggleQuote(state, {
        kind: "agent",
        bubbleId: seatId,
        characterFile: `${character}-2d`,
        lineIndex,
        line: AGENT_LINES[lineIndex]!,
        agentName,
      }),
    );
  }, []);

  const shiftLine = useCallback((delta: number) => {
    setCard((state) => {
      const quote = state.quote;
      if (!quote) return state;
      const lines = linesFor(quote);
      if (lines.length === 0) return state;
      const lineIndex = (((quote.lineIndex + delta) % lines.length) + lines.length) % lines.length;
      return { ...state, quote: { ...quote, lineIndex, line: lines[lineIndex]! } };
    });
  }, []);

  const closeCard = useCallback(() => {
    setCard((state) => ({ ...state, open: false }));
    setCardMode("quote");
    // Focus goes back to the office, where it was before the card took it.
    canvasRef.current?.focus({ preventScroll: true });
  }, []);

  const swapNpc = useCallback((npcId: string, characterFile: string) => {
    setNpcSwaps((prev) => {
      const next = { ...prev, [npcId]: characterFile };
      window.localStorage.setItem(NPC_SWAPS_KEY, JSON.stringify(next));
      return next;
    });
    const lines = CHARACTER_LINES[characterFile] ?? [];
    const lineIndex = lines.length > 0 ? randomIndex(lines.length) : 0;
    setCard((state) =>
      state.quote
        ? {
            ...state,
            quote: { ...state.quote, characterFile, lineIndex, line: lines[lineIndex] ?? "" },
          }
        : state,
    );
  }, []);

  // The canvas renderer draws every frame and handles the pointer; React hands it the data.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new OfficeRenderer(
      canvas,
      {
        onHoverAgent: (agent) =>
          setHoveredThreadId(agent && !agent.isPlaceholder ? (agent.id as ThreadId) : null),
        onClickAgent: (agent) => handleAgentClick(agent.id, agent.character, agent.name),
        onClickNpc: (npc) => handleNpcClick(npc.id, npc.characterFile),
        onZoom: setZoom,
        onOverscroll: setOverscroll,
        onReady: () => setArtReady(true),
        onSelectAgent: (agent) =>
          setAnnouncement(`${agent.name}, ${agent.title}, ${agent.projectName}`),
      },
      loadZoom(),
    );
    rendererRef.current = renderer;
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [handleAgentClick, handleNpcClick, setHoveredThreadId]);

  useEffect(() => {
    window.localStorage.setItem(ZOOM_KEY, String(zoom));
    rendererRef.current?.setZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    rendererRef.current?.setHour(chosenHour);
  }, [chosenHour]);

  const handlePan = useCallback((dx: number, dy: number) => {
    rendererRef.current?.panBy(dx, dy);
  }, []);

  // Measure the frame, to know how many tiles it takes to fill it.
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const seats = useMemo(
    () => assignOfficeSeats(projectThreads, threadLastVisitedAtById),
    [projectThreads, threadLastVisitedAtById],
  );
  const tileCount = Math.max(
    seats.length === 0 ? 1 : seats[seats.length - 1]!.tileIndex + 1,
    viewportTileCount(viewport, MIN_OFFICE_HEIGHT),
  );
  const agents = useMemo(() => toOfficeAgents(seats, workingTick), [seats, workingTick]);
  const npcs = useMemo(() => castOfficeNpcs(tileCount, npcSwaps), [tileCount, npcSwaps]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setTileCount(tileCount);
    renderer.setAgents(agents);
    renderer.setNpcs(npcs);
  }, [tileCount, agents, npcs]);

  return (
    <div ref={frameRef} className="relative min-h-0 min-w-0 flex-1 bg-[#1c1814]">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-label="Virtual office. Arrow keys pan, plus and minus zoom, [ and ] pick an agent, Enter opens what they say."
        className="absolute inset-0 block size-full cursor-grab touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-white/40 focus-visible:ring-inset"
        onKeyDown={(e) => {
          if (e.key === "Escape" && card.open) {
            e.preventDefault();
            closeCard();
          }
        }}
      />
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
      {artReady ? null : (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2.5 text-[13px] text-white/50"
        >
          <span className="size-4 animate-spin rounded-full border-2 border-white/15 border-t-white/60" />
          Setting up the office…
        </div>
      )}
      <EdgeGlow overscroll={overscroll} />
      <Joystick onPan={handlePan} />
      <OfficeHud
        hour={chosenHour ?? realHour}
        followingRealTime={chosenHour === null}
        zoom={zoom}
        onHourChange={setChosenHour}
        onUseRealTime={useRealTime}
        onZoomBy={zoomBy}
        onResetZoom={resetZoom}
      />
      <OfficeQuoteCard
        quote={card.quote}
        open={card.open}
        mode={cardMode}
        onShiftLine={shiftLine}
        onClose={closeCard}
        onModeChange={setCardMode}
        onSwap={swapNpc}
      />
    </div>
  );
});
