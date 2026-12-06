import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import type { SidebarThreadSummary } from "../../types";
import type { Project } from "../../types";
import {
  ChevronLeftIcon,
  ArrowRightLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  XIcon,
} from "lucide-react";
import { parseNpcCharacter } from "../../lib/npcIdentity";
import { compareByProminence } from "../../lib/npcProminence";
import { CHARACTER_LINES } from "./characterLines";
import { AGENT_LINES } from "./agentLines";
import { WORKING_MESSAGES } from "./workingMessages";
import { useOfficeHoverStore } from "./officeHoverStore";
import { useUiStateStore } from "../../uiStateStore";
import type { ThreadId } from "@piedpiper/contracts";

import { Joystick } from "./Joystick";
import { TIER_2, TIER_3, TIER_4, TIER_5, TIER_6, TIER_7 } from "./npcCharacters";
import { NPC_HOME_SPOTS } from "./officeKit";
import {
  MAX_ZOOM,
  MIN_OFFICE_HEIGHT,
  MIN_ZOOM,
  OfficeRenderer,
  type AgentMood,
  type EdgeOverscroll,
  type OfficeAgent,
  type OfficeNpc,
} from "./officeRenderer";
import { CLUSTERS_PER_TILE, SEATS_PER_CLUSTER, TILE_H, TILE_W } from "./seatLayout";

const ZOOM_KEY = "office-mode-zoom";
function loadZoom(): number {
  if (typeof window === "undefined") return 1;
  const stored = window.localStorage.getItem(ZOOM_KEY);
  const parsed = stored ? Number.parseFloat(stored) : 1;
  return Number.isFinite(parsed) && parsed >= MIN_ZOOM && parsed <= MAX_ZOOM ? parsed : 1;
}

function hourOfDay(): number {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
}

function formatHour(hour: number): string {
  const h = hour % 24;
  const whole = Math.floor(h);
  const minutes = Math.round((h - whole) * 60) % 60;
  return `${String(whole).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

const NPC_COUNT_PER_TILE = 8;

const HUD_PILL_STYLE: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  padding: 4,
  borderRadius: 999,
  backgroundColor: "rgba(0,0,0,0.3)",
  backdropFilter: "blur(8px)",
  WebkitBackdropFilter: "blur(8px)",
  border: "1px solid rgba(255,255,255,0.15)",
};

const NPC_SWAPS_KEY = "office-mode-npc-swaps";
function loadNpcSwaps(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(NPC_SWAPS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
function saveNpcSwaps(swaps: Record<string, string>) {
  window.localStorage.setItem(NPC_SWAPS_KEY, JSON.stringify(swaps));
}

// Edge-glow scaling: maps the user's over-scroll pixels to a glow width
// (slower growth, reaches the 80px max at ~300px overflow). Opacity scales
// the same way.
const glowSize = (over: number) => Math.min(over * 0.27, 80);
const glowOpacity = (over: number) => Math.min((over * 0.27) / 80, 1) * 0.5;

interface OfficeModeProps {
  projectThreads: ReadonlyArray<{
    project: Project;
    threads: SidebarThreadSummary[];
  }>;
}

const SwapPicker = memo(function SwapPicker({
  currentCharFile,
  coreChars,
  extendedChars,
  onSelect,
  onClose,
}: {
  currentCharFile: string;
  coreChars: string[];
  extendedChars: string[];
  onSelect: (charId: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"core" | "extended">("core");
  const gridRef = useRef<HTMLDivElement>(null);
  const chars = tab === "core" ? coreChars : extendedChars;
  return (
    <div
      style={{
        padding: "12px 16px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        flex: 1,
        minHeight: 0,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div
          style={{
            display: "flex",
            gap: 2,
            background: "rgba(255,255,255,0.06)",
            borderRadius: 999,
            padding: 2,
          }}
        >
          {(["core", "extended"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setTab(t);
                gridRef.current?.scrollTo(0, 0);
              }}
              style={{
                background: tab === t ? "rgba(255,255,255,0.12)" : "transparent",
                border: "none",
                borderRadius: 999,
                color: tab === t ? "rgba(255,255,255,0.9)" : "rgba(255,255,255,0.4)",
                cursor: "pointer",
                padding: "4px 12px",
                fontSize: 11,
                fontWeight: 500,
                transition: "all 0.15s",
              }}
            >
              {t === "core" ? "Core" : "Extended"}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          style={{
            background: "none",
            border: "none",
            color: "rgba(255,255,255,0.4)",
            cursor: "pointer",
            padding: 2,
            display: "flex",
          }}
        >
          <XIcon size={14} />
        </button>
      </div>
      <div
        ref={gridRef}
        onClick={(e) => e.stopPropagation()}
        style={{
          flex: 1,
          overflowY: "auto",
          maxHeight: 320,
          display: "grid",
          gridTemplateColumns: "repeat(4, 1fr)",
          gap: 4,
        }}
      >
        {chars.map((charId) => {
          const p = parseNpcCharacter(charId);
          return (
            <button
              key={charId}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelect(charId);
              }}
              style={{
                background: currentCharFile === charId ? "rgba(255,255,255,0.1)" : "transparent",
                border: "none",
                borderRadius: 8,
                padding: "6px 4px",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 3,
                transition: "background 0.1s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "rgba(255,255,255,0.08)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background =
                  currentCharFile === charId ? "rgba(255,255,255,0.1)" : "transparent";
              }}
            >
              <img
                src={`/characters/npcs/${charId}.png`}
                alt=""
                draggable={false}
                style={{ height: 40, width: "auto" }}
              />
              <span
                style={{
                  fontSize: 9,
                  color: "rgba(255,255,255,0.45)",
                  textAlign: "center",
                  lineHeight: 1.2,
                  maxWidth: 70,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {p?.shortName ?? ""}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

export const OfficeMode = memo(function OfficeMode({ projectThreads }: OfficeModeProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<OfficeRenderer | null>(null);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number>(loadZoom);
  const adjustZoom = useCallback((delta: number) => {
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
  const [npcSwaps, setNpcSwaps] = useState<Record<string, string>>(loadNpcSwaps);

  const handleSwapNpc = useCallback((npcId: string, newCharacterFile: string) => {
    setNpcSwaps((prev) => {
      const next = { ...prev, [npcId]: newCharacterFile };
      saveNpcSwaps(next);
      return next;
    });
  }, []);

  const setHoveredThreadId = useOfficeHoverStore((s) => s.setHoveredThreadId);
  const threadLastVisitedAtById = useUiStateStore((s) => s.threadLastVisitedAtById);
  const [floatingCardMode, setFloatingCardMode] = useState<"quote" | "swap">("quote");
  // Ticks every 30s so working messages rotate
  const [workingTick, setWorkingTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setWorkingTick((t) => t + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  // Each edge stores the amount of scroll overflow in px (0 = no glow)
  const [edgeGlow, setEdgeGlow] = useState<EdgeOverscroll>({
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  });
  const [speechBubble, setSpeechBubble] = useState<{
    kind: "npc" | "agent";
    bubbleId: string;
    characterFile: string;
    lineIndex: number;
    line: string;
    agentName?: string;
  } | null>(null);
  const lastSpeechRef = useRef(speechBubble);
  if (speechBubble) lastSpeechRef.current = speechBubble;
  const displayBubble = speechBubble ?? lastSpeechRef.current;

  const handleNpcClick = useCallback((npcId: string, characterFile: string) => {
    const lines = CHARACTER_LINES[characterFile];
    if (!lines || lines.length === 0) return;
    setSpeechBubble((prev) => {
      if (prev?.kind === "npc" && prev.bubbleId === npcId) return null;
      const lineIndex = Math.floor(Math.random() * lines.length);
      return { kind: "npc", bubbleId: npcId, characterFile, lineIndex, line: lines[lineIndex]! };
    });
  }, []);

  const handleAgentClick = useCallback(
    (seatId: string, agentCharacter: string, agentName: string) => {
      if (AGENT_LINES.length === 0) return;
      const characterFile = `${agentCharacter}-2d`;
      setSpeechBubble((prev) => {
        if (prev?.kind === "agent" && prev.bubbleId === seatId) return null;
        const lineIndex = Math.floor(Math.random() * AGENT_LINES.length);
        return {
          kind: "agent",
          bubbleId: seatId,
          characterFile,
          lineIndex,
          line: AGENT_LINES[lineIndex]!,
          agentName,
        };
      });
    },
    [],
  );

  const shiftLine = useCallback((delta: number) => {
    setSpeechBubble((prev) => {
      if (!prev) return null;
      const lines = prev.kind === "agent" ? AGENT_LINES : CHARACTER_LINES[prev.characterFile];
      if (!lines || lines.length === 0) return prev;
      const nextIndex = (((prev.lineIndex + delta) % lines.length) + lines.length) % lines.length;
      return { ...prev, lineIndex: nextIndex, line: lines[nextIndex]! };
    });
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
        onOverscroll: setEdgeGlow,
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

  // Measure the frame, to know how many tiles it takes to fill it
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const assignments = useMemo(() => {
    // 12 base agent characters, each named after a historically/culturally
    // significant machine, computer, or AI. When the same visual is reused
    // across multiple seats, an incremental number is appended (e.g., Apollo II).
    const AGENT_CHARACTERS: { file: string; name: string }[] = [
      { file: "agent-architect", name: "Apollo" },
      { file: "agent-backend", name: "HAL" },
      { file: "agent-base-01", name: "ENIAC" },
      { file: "agent-ceo", name: "Colossus" },
      { file: "agent-designer", name: "Ada" },
      { file: "agent-devops", name: "Turing" },
      { file: "agent-frontend", name: "ATLAS" },
      { file: "agent-fullstack", name: "Babbage" },
      { file: "agent-graphics-design", name: "Deep Blue" },
      { file: "agent-qa", name: "WOPR" },
      { file: "agent-reviewer", name: "Artemis" },
      { file: "agent-security", name: "Sentinel" },
    ];
    // Seeded shuffle for stable randomization
    const shuffleAgents = (seed: number): typeof AGENT_CHARACTERS => {
      const copy = [...AGENT_CHARACTERS];
      let s = seed;
      for (let i = copy.length - 1; i > 0; i--) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const j = s % (i + 1);
        [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      }
      return copy;
    };
    // Track how many times each base name has been used for incremental numbering
    const nameCount = new Map<string, number>();
    // Cycle through shuffled agents; reshuffle every 12
    const pickAgent = (index: number): { file: string; displayName: string } => {
      const cycle = Math.floor(index / AGENT_CHARACTERS.length);
      const offset = index % AGENT_CHARACTERS.length;
      const shuffled = shuffleAgents(42 + cycle * 7919);
      const agent = shuffled[offset]!;
      const count = (nameCount.get(agent.name) ?? 0) + 1;
      nameCount.set(agent.name, count);
      const ROMAN = ["", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
      const displayName = count === 1 ? agent.name : `${agent.name} ${ROMAN[count] ?? count}`;
      return { file: agent.file, displayName };
    };

    const result: {
      id: string;
      title: string;
      isPlaceholder: boolean;
      statusLabel: string | null;
      statusPulse: boolean;
      tileIndex: number;
      seatIdx: number;
      clusterInTile: number;
      projectName: string;
      agentCharacter: string;
      agentName: string;
    }[] = [];

    let clusterCursor = 0;
    let agentIndex = 0;

    // Sort projects by id for stable cluster assignment regardless of sidebar sort
    const stableProjects = projectThreads.toSorted((a, b) =>
      a.project.id.localeCompare(b.project.id),
    );
    for (const { project, threads } of stableProjects) {
      // Sort threads by createdAt (oldest first), falling back to id, for stable seats
      const stableThreads = threads.toSorted((a, b) => {
        const aTime = a.createdAt ?? "";
        const bTime = b.createdAt ?? "";
        if (aTime !== bTime) return aTime.localeCompare(bTime);
        return a.id.localeCompare(b.id);
      });
      let seatInProject = 0;

      if (stableThreads.length === 0) {
        const tileIndex = Math.floor(clusterCursor / CLUSTERS_PER_TILE);
        const clusterInTile = clusterCursor % CLUSTERS_PER_TILE;
        result.push({
          id: `empty-${project.id}`,
          title: project.name,
          isPlaceholder: true,
          statusLabel: null,
          statusPulse: false,
          tileIndex,
          seatIdx: 0,
          clusterInTile,
          projectName: project.name,
          ...(() => {
            const a = pickAgent(agentIndex++);
            return { agentCharacter: a.file, agentName: a.displayName };
          })(),
        });
      }
      for (const thread of stableThreads) {
        const globalCluster = clusterCursor + Math.floor(seatInProject / SEATS_PER_CLUSTER);
        const seatIdx = seatInProject % SEATS_PER_CLUSTER;
        const tileIndex = Math.floor(globalCluster / CLUSTERS_PER_TILE);
        const clusterInTile = globalCluster % CLUSTERS_PER_TILE;
        const status = resolveThreadStatusPill({
          thread: { ...thread, lastVisitedAt: threadLastVisitedAtById[thread.id] },
        });

        result.push({
          id: thread.id,
          title: thread.title || "Untitled",
          isPlaceholder: false,
          statusLabel: status?.label ?? null,
          statusPulse: status?.pulse ?? false,
          tileIndex,
          seatIdx,
          clusterInTile,
          projectName: project.name,
          ...(() => {
            const a = pickAgent(agentIndex++);
            return { agentCharacter: a.file, agentName: a.displayName };
          })(),
        });
        seatInProject++;
      }
      clusterCursor += Math.max(1, Math.ceil(threads.length / SEATS_PER_CLUSTER));
    }

    return result;
  }, [projectThreads, threadLastVisitedAtById]);

  // Number of tiles needed to fill the viewport width (at zoom 1, where tiles are narrowest)
  const viewportTileCount = useMemo(() => {
    if (viewport.w === 0) return 1;
    const tileWidthPx = (Math.max(viewport.h, MIN_OFFICE_HEIGHT) * TILE_W) / TILE_H;
    return Math.max(1, Math.ceil(viewport.w / tileWidthPx));
  }, [viewport]);

  const tileCount = useMemo(() => {
    const fromAssignments =
      assignments.length === 0 ? 1 : assignments[assignments.length - 1]!.tileIndex + 1;
    return Math.max(fromAssignments, viewportTileCount);
  }, [assignments, viewportTileCount]);

  const agents = useMemo(
    () =>
      assignments.map((seat): OfficeAgent => {
        // Working = pulsing (active session). Sleeping = truly idle (no status at all).
        // Resting = finished, one way or the other. Anything else is waiting on the user.
        const mood: AgentMood = seat.statusPulse
          ? "working"
          : seat.statusLabel === null
            ? "sleeping"
            : seat.statusLabel === "Completed" || seat.statusLabel === "Failed"
              ? "resting"
              : "active";
        // Pick a stable working message based on thread id + a coarse time bucket
        // so the label changes naturally over time
        let hash = 0;
        for (let i = 0; i < seat.id.length; i++) hash = (hash * 31 + seat.id.charCodeAt(i)) >>> 0;
        return {
          id: seat.id,
          tile: seat.tileIndex,
          cluster: seat.clusterInTile,
          seatIdx: seat.seatIdx,
          character: seat.agentCharacter,
          name: seat.agentName,
          title: seat.title,
          projectName: seat.projectName,
          isPlaceholder: seat.isPlaceholder,
          mood,
          message:
            mood === "working"
              ? WORKING_MESSAGES[(hash + workingTick) % WORKING_MESSAGES.length]!
              : null,
        };
      }),
    [assignments, workingTick],
  );

  const npcs = useMemo(() => {
    // Seeded shuffle per tile so positions are randomized but stable
    const seededShuffle = <T,>(arr: readonly T[], seed: number): T[] => {
      const copy = [...arr];
      let s = seed;
      for (let i = copy.length - 1; i > 0; i--) {
        s = (s * 1664525 + 1013904223) >>> 0;
        const j = s % (i + 1);
        [copy[i], copy[j]] = [copy[j]!, copy[i]!];
      }
      return copy;
    };
    // Build a tiered character pool: shuffle each tier, then concatenate
    const CHAR_SEED = 31337;
    const tieredCharacters = [
      ...seededShuffle(TIER_2, CHAR_SEED + 1),
      ...seededShuffle(TIER_3, CHAR_SEED + 2),
      ...seededShuffle(TIER_4, CHAR_SEED + 3),
      ...seededShuffle(TIER_5, CHAR_SEED + 4),
      ...seededShuffle(TIER_6, CHAR_SEED + 5),
      ...seededShuffle(TIER_7, CHAR_SEED + 6),
    ];
    const spots = NPC_HOME_SPOTS.map((_, index) => index);
    const result: OfficeNpc[] = [];
    for (let tile = 0; tile < tileCount; tile++) {
      const shuffledSpots = seededShuffle(spots, tile * 7919 + 42);
      for (let i = 0; i < NPC_COUNT_PER_TILE; i++) {
        const id = `npc-${tile}-${i}`;
        const charIdx = (tile * NPC_COUNT_PER_TILE + i) % tieredCharacters.length;
        result.push({
          id,
          tile,
          spot: shuffledSpots[i % shuffledSpots.length]!,
          // User swaps from localStorage win over the default cast
          characterFile: npcSwaps[id] ?? tieredCharacters[charIdx]!,
        });
      }
    }
    return result;
  }, [tileCount, npcSwaps]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setTileCount(tileCount);
    renderer.setAgents(agents);
    renderer.setNpcs(npcs);
  }, [tileCount, agents, npcs]);

  const shownHour = chosenHour ?? realHour;

  return (
    <div
      ref={frameRef}
      style={{ position: "relative", flex: 1, minHeight: 0, minWidth: 0, background: "#1c1814" }}
    >
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          display: "block",
          cursor: "grab",
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
        }}
      />

      {/* Edge glow overlays — scale with how far user tries to scroll past edge */}
      {(() => {
        const base = {
          position: "absolute" as const,
          pointerEvents: "none" as const,
          zIndex: 400000,
        };
        return (
          <>
            {edgeGlow.top > 0 && (
              <div
                style={{
                  ...base,
                  top: 0,
                  left: 0,
                  right: 0,
                  height: glowSize(edgeGlow.top),
                  opacity: glowOpacity(edgeGlow.top),
                  background: "linear-gradient(to bottom, rgba(239,68,68,0.9), transparent)",
                }}
              />
            )}
            {edgeGlow.bottom > 0 && (
              <div
                style={{
                  ...base,
                  bottom: 0,
                  left: 0,
                  right: 0,
                  height: glowSize(edgeGlow.bottom),
                  opacity: glowOpacity(edgeGlow.bottom),
                  background: "linear-gradient(to top, rgba(239,68,68,0.9), transparent)",
                }}
              />
            )}
            {edgeGlow.left > 0 && (
              <div
                style={{
                  ...base,
                  top: 0,
                  bottom: 0,
                  left: 0,
                  width: glowSize(edgeGlow.left),
                  opacity: glowOpacity(edgeGlow.left),
                  background: "linear-gradient(to right, rgba(239,68,68,0.9), transparent)",
                }}
              />
            )}
            {edgeGlow.right > 0 && (
              <div
                style={{
                  ...base,
                  top: 0,
                  bottom: 0,
                  right: 0,
                  width: glowSize(edgeGlow.right),
                  opacity: glowOpacity(edgeGlow.right),
                  background: "linear-gradient(to left, rgba(239,68,68,0.9), transparent)",
                }}
              />
            )}
          </>
        );
      })()}

      {/* Joystick overlay */}
      <Joystick onPan={handlePan} />

      {/* Time of day and zoom controls — top right, match the joystick bg */}
      <div
        // Classes, not inline, so it can clear the native window buttons on Windows and Linux.
        className="top-4 right-4 wco:right-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)]"
        style={
          {
            position: "absolute",
            zIndex: 9999999,
            display: "flex",
            alignItems: "center",
            gap: 8,
            WebkitAppRegion: "no-drag",
          } as React.CSSProperties
        }
      >
        <div style={{ ...HUD_PILL_STYLE, gap: 6, padding: "4px 4px 4px 12px" }}>
          <span
            style={{
              minWidth: 38,
              color: "rgba(255,255,255,0.85)",
              fontSize: 12,
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {formatHour(shownHour)}
          </span>
          <input
            type="range"
            min={0}
            max={24}
            step={0.25}
            value={shownHour}
            onChange={(e) => setChosenHour(Number(e.target.value))}
            aria-label="Time of day"
            style={{ width: 110, accentColor: "#ffc777", cursor: "pointer" }}
          />
          <button
            type="button"
            onClick={() => setChosenHour(null)}
            aria-label="Use the real time"
            title="Use the real time"
            style={{
              width: 28,
              height: 28,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              border: "none",
              borderRadius: 999,
              background: chosenHour === null ? "rgba(255,199,119,0.35)" : "transparent",
              color: "rgba(255,255,255,0.85)",
              cursor: "pointer",
            }}
          >
            <ClockIcon size={14} />
          </button>
        </div>
        <div style={HUD_PILL_STYLE}>
          <button
            type="button"
            onClick={() => adjustZoom(-0.1)}
            aria-label="Zoom out"
            style={{
              width: 28,
              height: 28,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              border: "none",
              borderRadius: 999,
              background: "transparent",
              color: "rgba(255,255,255,0.85)",
              cursor: "pointer",
              fontSize: 16,
              fontWeight: 300,
              transition: "background 0.15s ease",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.08)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            −
          </button>
          <button
            type="button"
            onClick={resetZoom}
            aria-label="Reset zoom"
            style={{
              minWidth: 46,
              height: 28,
              padding: "0 10px",
              border: "none",
              borderRadius: 999,
              background: "transparent",
              color: "rgba(255,255,255,0.85)",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 600,
              fontVariantNumeric: "tabular-nums",
              transition: "background 0.15s ease",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.08)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(0.1)}
            aria-label="Zoom in"
            style={{
              width: 28,
              height: 28,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              border: "none",
              borderRadius: 999,
              background: "transparent",
              color: "rgba(255,255,255,0.85)",
              cursor: "pointer",
              fontSize: 15,
              fontWeight: 300,
              transition: "background 0.15s ease",
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.08)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            +
          </button>
        </div>
      </div>

      {/* Unified floating card — switches between quote and swap mode */}
      {(() => {
        const charImg = displayBubble
          ? displayBubble.kind === "agent"
            ? `/characters/resized-agents/${displayBubble.characterFile}.png`
            : `/characters/npcs/${displayBubble.characterFile}.png`
          : null;
        const parsedBubbleNpc =
          displayBubble?.kind === "npc" ? parseNpcCharacter(displayBubble.characterFile) : null;
        const isSwapMode = floatingCardMode === "swap" && displayBubble?.kind === "npc";
        return (
          <div
            style={{
              position: "absolute",
              bottom: 24,
              left: "50%",
              transform: `translateX(-50%) translateY(${speechBubble ? "0" : "calc(100% + 40px)"})`,
              opacity: speechBubble ? 1 : 0,
              transition: "transform 0.35s cubic-bezier(0.4,0,0.2,1), opacity 0.35s ease",
              zIndex: 200000,
              width: "min(600px, calc(100% - 48px))",
              minHeight: isSwapMode ? 400 : 160,
              background: "rgba(0,0,0,0.55)",
              backdropFilter: "blur(40px)",
              WebkitBackdropFilter: "blur(40px)",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: 16,
              boxShadow: "0 8px 32px rgba(0,0,0,0.3)",
              pointerEvents: speechBubble ? "auto" : "none",
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {/* Quote mode content */}
            {!isSwapMode && (
              <div
                style={{
                  padding: "16px 24px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 14,
                  flex: 1,
                  justifyContent: "center",
                }}
              >
                {/* Nav buttons — top right */}
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 16,
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      shiftLine(-1);
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "rgba(255,255,255,0.35)",
                      cursor: "pointer",
                      padding: 2,
                      display: "flex",
                      transition: "color 0.15s",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = "white";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = "rgba(255,255,255,0.35)";
                    }}
                  >
                    <ChevronLeftIcon size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      shiftLine(1);
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "rgba(255,255,255,0.35)",
                      cursor: "pointer",
                      padding: 2,
                      display: "flex",
                      transition: "color 0.15s",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = "white";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = "rgba(255,255,255,0.35)";
                    }}
                  >
                    <ChevronRightIcon size={16} />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSpeechBubble(null);
                      setFloatingCardMode("quote");
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "rgba(255,255,255,0.35)",
                      cursor: "pointer",
                      padding: 2,
                      display: "flex",
                      marginLeft: 4,
                      transition: "color 0.15s",
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.color = "white";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.color = "rgba(255,255,255,0.35)";
                    }}
                  >
                    <XIcon size={14} />
                  </button>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
                  {charImg && (
                    <img
                      src={charImg}
                      alt=""
                      draggable={false}
                      style={{
                        height: 96,
                        width: "auto",
                        maxWidth: "none",
                        flexShrink: 0,
                        transition: "height 0.3s ease",
                      }}
                    />
                  )}
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
                    {(parsedBubbleNpc || displayBubble?.agentName) && (
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span
                          style={{
                            color: "rgba(255,255,255,0.5)",
                            fontSize: 13,
                            fontWeight: 400,
                            letterSpacing: "0.02em",
                          }}
                        >
                          {parsedBubbleNpc?.shortName ?? displayBubble?.agentName}
                        </span>
                        {displayBubble?.kind === "npc" && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFloatingCardMode("swap");
                            }}
                            title="Swap character"
                            style={{
                              background: "none",
                              border: "none",
                              color: "rgba(255,255,255,0.3)",
                              cursor: "pointer",
                              padding: 2,
                              display: "flex",
                              transition: "color 0.15s",
                            }}
                            onMouseEnter={(e) => {
                              e.currentTarget.style.color = "rgba(255,255,255,0.7)";
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.style.color = "rgba(255,255,255,0.3)";
                            }}
                          >
                            <ArrowRightLeftIcon size={12} />
                          </button>
                        )}
                      </div>
                    )}
                    <p
                      style={{
                        margin: 0,
                        color: "white",
                        fontSize: 16,
                        fontWeight: 500,
                        lineHeight: 1.5,
                      }}
                    >
                      {displayBubble?.line}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Swap mode — character picker grid with Core/Extended tabs */}
            {isSwapMode &&
              displayBubble &&
              (() => {
                const CORE_CHARS = [...TIER_2, ...TIER_3].toSorted((a, b) => {
                  const showA = parseNpcCharacter(a)?.show ?? "";
                  const showB = parseNpcCharacter(b)?.show ?? "";
                  const showOrder = { sv: 0, tech: 1 } as Record<string, number>;
                  const orderDiff = (showOrder[showA] ?? 9) - (showOrder[showB] ?? 9);
                  if (orderDiff !== 0) return orderDiff;
                  return compareByProminence(a, b);
                });
                const EXTENDED_CHARS = [...TIER_4, ...TIER_5, ...TIER_6, ...TIER_7];
                return (
                  <SwapPicker
                    currentCharFile={displayBubble.characterFile}
                    coreChars={CORE_CHARS}
                    extendedChars={EXTENDED_CHARS}
                    onSelect={(charId) => {
                      handleSwapNpc(displayBubble.bubbleId, charId);
                      const newLines = CHARACTER_LINES[charId];
                      setSpeechBubble((prev) => {
                        if (!prev) return null;
                        const lineIndex =
                          newLines && newLines.length > 0
                            ? Math.floor(Math.random() * newLines.length)
                            : 0;
                        return {
                          ...prev,
                          characterFile: charId,
                          lineIndex,
                          line: newLines?.[lineIndex] ?? "",
                        };
                      });
                      setFloatingCardMode("quote");
                    }}
                    onClose={() => setFloatingCardMode("quote")}
                  />
                );
              })()}
          </div>
        );
      })()}
    </div>
  );
});
