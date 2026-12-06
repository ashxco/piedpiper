/**
 * Pure assignment of who is in the office: a desk for every thread (an agent with a
 * name), and the NPCs standing around each tile. Stable for the same input, so seats
 * and faces do not shuffle between renders.
 */
import type { Project, SidebarThreadSummary } from "../../types";
import { isWorkingStatus, resolveThreadStatusPill, type ThreadStatusPill } from "../Sidebar.logic";
import { NPC_HOME_SPOTS } from "./officeKit";
import type { AgentMood, OfficeAgent, OfficeNpc } from "./officeRenderer";
import { TIER_2, TIER_3, TIER_4, TIER_5, TIER_6, TIER_7 } from "./npcCharacters";
import { CLUSTERS_PER_TILE, SEATS_PER_CLUSTER, TILE_H, TILE_W } from "./seatLayout";
import { WORKING_MESSAGES } from "./workingMessages";

export interface OfficeProjectThreads {
  project: Project;
  threads: SidebarThreadSummary[];
}

/** One desk seat: a thread, or a project with no threads yet keeping one warm. */
export interface OfficeSeat {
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
}

/**
 * The 12 agent characters, each named after a significant machine, computer or AI.
 * When one is used more than once, a numeral is appended (Apollo II).
 */
const AGENT_CHARACTERS: ReadonlyArray<{ file: string; name: string }> = [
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
const ROMAN = ["", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
const NPC_COUNT_PER_TILE = 8;
const NPC_CAST_SEED = 31337;

/** A seeded Fisher–Yates shuffle, so "random" orders are the same every time. */
export function seededShuffle<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items];
  let s = seed;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

/** FNV-1a: a well-spread hash, so short ids still pick characters evenly. */
function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * The character for a seat comes from its own id alone, so creating or archiving a
 * thread anywhere else never changes who sits at this desk.
 */
export function agentCharacterFor(seatId: string): { file: string; name: string } {
  return AGENT_CHARACTERS[fnv1a(seatId) % AGENT_CHARACTERS.length]!;
}

/**
 * Names every seat, numbering characters that appear more than once (Apollo, Apollo II)
 * in the order the threads were created. A new thread is the newest, so it takes the
 * next numeral and never renames anyone already there. Empty projects' placeholders are
 * numbered after every thread, so one coming or going never renames a thread's agent.
 */
function nameAgents(seats: OfficeSeat[], appearedAt: ReadonlyMap<string, string>): void {
  const order = seats.toSorted((a, b) => {
    if (a.isPlaceholder !== b.isPlaceholder) return a.isPlaceholder ? 1 : -1;
    const aTime = appearedAt.get(a.id) ?? "";
    const bTime = appearedAt.get(b.id) ?? "";
    return aTime !== bTime ? aTime.localeCompare(bTime) : a.id.localeCompare(b.id);
  });
  const timesUsed = new Map<string, number>();
  for (const seat of order) {
    const base = agentCharacterFor(seat.id);
    const count = (timesUsed.get(base.name) ?? 0) + 1;
    timesUsed.set(base.name, count);
    seat.agentCharacter = base.file;
    seat.agentName = count === 1 ? base.name : `${base.name} ${ROMAN[count - 1] ?? count}`;
  }
}

/**
 * Seats every thread at a desk. Each project takes whole clusters of four desks,
 * in project id order, and its threads sit oldest first.
 */
export function assignOfficeSeats(
  projectThreads: ReadonlyArray<OfficeProjectThreads>,
  threadLastVisitedAtById: Readonly<Record<string, string | undefined>>,
): OfficeSeat[] {
  const seats: OfficeSeat[] = [];
  const appearedAt = new Map<string, string>();
  let clusterCursor = 0;
  const projects = projectThreads.toSorted((a, b) => a.project.id.localeCompare(b.project.id));
  for (const { project, threads } of projects) {
    const ordered = threads.toSorted((a, b) => {
      const aTime = a.createdAt ?? "";
      const bTime = b.createdAt ?? "";
      return aTime !== bTime ? aTime.localeCompare(bTime) : a.id.localeCompare(b.id);
    });
    if (ordered.length === 0) {
      const id = `empty-${project.id}`;
      appearedAt.set(id, project.createdAt ?? "");
      seats.push({
        id,
        title: project.name,
        isPlaceholder: true,
        statusLabel: null,
        statusPulse: false,
        tileIndex: Math.floor(clusterCursor / CLUSTERS_PER_TILE),
        seatIdx: 0,
        clusterInTile: clusterCursor % CLUSTERS_PER_TILE,
        projectName: project.name,
        agentCharacter: "",
        agentName: "",
      });
    }
    ordered.forEach((thread, seatInProject) => {
      const globalCluster = clusterCursor + Math.floor(seatInProject / SEATS_PER_CLUSTER);
      const status = resolveThreadStatusPill({
        thread: { ...thread, lastVisitedAt: threadLastVisitedAtById[thread.id] },
      });
      appearedAt.set(thread.id, thread.createdAt ?? "");
      seats.push({
        id: thread.id,
        title: thread.title || "Untitled",
        isPlaceholder: false,
        statusLabel: status?.label ?? null,
        statusPulse: status?.pulse ?? false,
        tileIndex: Math.floor(globalCluster / CLUSTERS_PER_TILE),
        seatIdx: seatInProject % SEATS_PER_CLUSTER,
        clusterInTile: globalCluster % CLUSTERS_PER_TILE,
        projectName: project.name,
        agentCharacter: "",
        agentName: "",
      });
    });
    clusterCursor += Math.max(1, Math.ceil(threads.length / SEATS_PER_CLUSTER));
  }
  nameAgents(seats, appearedAt);
  return seats;
}

/**
 * Working = the agent is running. Sleeping = no status at all. Resting = finished, one
 * way or the other. Anything else is waiting on the user.
 */
export function seatMood(seat: Pick<OfficeSeat, "statusLabel">): AgentMood {
  if (isWorkingStatus({ label: seat.statusLabel as ThreadStatusPill["label"] })) return "working";
  if (seat.statusLabel === null) return "sleeping";
  if (seat.statusLabel === "Completed" || seat.statusLabel === "Failed") return "resting";
  return "active";
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash;
}

/** The agents the renderer draws. `workingTick` rotates what working agents say they are doing. */
export function toOfficeAgents(
  seats: ReadonlyArray<OfficeSeat>,
  workingTick: number,
): OfficeAgent[] {
  return seats.map((seat) => {
    const mood = seatMood(seat);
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
          ? WORKING_MESSAGES[(hashString(seat.id) + workingTick) % WORKING_MESSAGES.length]!
          : null,
    };
  });
}

/** How many tiles it takes to fill a viewport at zoom 1, where tiles are narrowest. */
export function viewportTileCount(
  viewport: { w: number; h: number },
  minOfficeHeight: number,
): number {
  if (viewport.w === 0) return 1;
  const tileWidthPx = (Math.max(viewport.h, minOfficeHeight) * TILE_W) / TILE_H;
  return Math.max(1, Math.ceil(viewport.w / tileWidthPx));
}

const TIERED_CAST = [
  ...seededShuffle(TIER_2, NPC_CAST_SEED + 1),
  ...seededShuffle(TIER_3, NPC_CAST_SEED + 2),
  ...seededShuffle(TIER_4, NPC_CAST_SEED + 3),
  ...seededShuffle(TIER_5, NPC_CAST_SEED + 4),
  ...seededShuffle(TIER_6, NPC_CAST_SEED + 5),
  ...seededShuffle(TIER_7, NPC_CAST_SEED + 6),
];

/**
 * The NPCs on each tile, at shuffled home spots. Higher tiers come first, so a small
 * office shows the main cast; a swap the user made replaces that NPC's character.
 */
export function castOfficeNpcs(
  tileCount: number,
  swaps: Readonly<Record<string, string>>,
): OfficeNpc[] {
  const spots = NPC_HOME_SPOTS.map((_, index) => index);
  const npcs: OfficeNpc[] = [];
  for (let tile = 0; tile < tileCount; tile++) {
    const shuffledSpots = seededShuffle(spots, tile * 7919 + 42);
    for (let i = 0; i < NPC_COUNT_PER_TILE; i++) {
      const id = `npc-${tile}-${i}`;
      npcs.push({
        id,
        tile,
        spot: shuffledSpots[i % shuffledSpots.length]!,
        characterFile:
          swaps[id] ?? TIERED_CAST[(tile * NPC_COUNT_PER_TILE + i) % TIERED_CAST.length]!,
      });
    }
  }
  return npcs;
}

const KNOWN_NPC_CHARACTERS = new Set<string>(TIERED_CAST);

/**
 * The NPC swaps saved in local storage, keeping only entries that name a character the
 * office can draw. Anything malformed reads as no swaps rather than breaking the office.
 */
export function parseNpcSwaps(raw: string | null): Record<string, string> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const swaps: Record<string, string> = {};
  for (const [npcId, characterFile] of Object.entries(parsed)) {
    if (typeof characterFile === "string" && KNOWN_NPC_CHARACTERS.has(characterFile)) {
      swaps[npcId] = characterFile;
    }
  }
  return swaps;
}

/** The still picture of a character, for the quote card and the swap picker. */
export function characterStillUrl(kind: "npc" | "agent", characterFile: string): string {
  return kind === "agent"
    ? `/characters/resized-agents/${characterFile}.webp`
    : `/characters/npcs/${characterFile}.webp`;
}
