/**
 * Draws the office on a canvas and runs its life: the camera, the time of day,
 * agents at their desks, agents walking off to gather, and pointer handling.
 *
 * React owns the data (which agents and NPCs exist, zoom, hour); this class owns
 * every frame. No React here.
 */
import {
  CHAIR_BACK_RECT,
  CHAIR_FRONT_RECT,
  DESK_RECT,
  DESK_SCREENS,
  DESK_SHEET_URL,
  HUDDLE_LINES,
  NPC_HOME_SPOTS,
  KIT_SHEET_URLS,
  SHELL_URLS,
  SKY_URLS,
  pieceArt,
  type DayLook,
  type Rect,
} from "./officeKit";
import {
  ROOMY,
  deskSpot,
  isTileFlipped,
  laneXs,
  lightAt,
  npcHomeSpot,
  tileLayout,
  wayTo,
  type DeskSpot,
  type GatherPlace,
  type GatherSpot,
  type OfficeLight,
  type PlacedPiece,
  type Point,
  type SeatSpot,
} from "./officeLayout";
import { CLUSTERS_PER_TILE, TILE_H, TILE_W } from "./seatLayout";
import { SCREEN_PAINTERS, type ScreenKind } from "./officeScreens";

export type AgentMood = "working" | "active" | "resting" | "sleeping";

export interface OfficeAgent {
  id: string;
  tile: number;
  cluster: number;
  seatIdx: number;
  /** Sprite base name, e.g. "agent-qa". */
  character: string;
  name: string;
  title: string;
  projectName: string;
  /** A project with no threads yet keeps one desk warm. */
  isPlaceholder: boolean;
  mood: AgentMood;
  /** Shown over the agent's head while it works. */
  message: string | null;
}

export interface OfficeNpc {
  id: string;
  tile: number;
  /** Index into the NPC home spots. */
  spot: number;
  characterFile: string;
}

export interface EdgeOverscroll {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface OfficeRendererCallbacks {
  onHoverAgent: (agent: OfficeAgent | null) => void;
  onClickAgent: (agent: OfficeAgent) => void;
  onClickNpc: (npc: OfficeNpc) => void;
  onZoom: (zoom: number) => void;
  onOverscroll: (edges: EdgeOverscroll) => void;
  /** The building, the view and the furniture have arrived and the office is drawn. */
  onReady: () => void;
  /** An agent picked from the keyboard, for announcing who it is. */
  onSelectAgent: (agent: OfficeAgent) => void;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 2;
/** The office is drawn at least this tall, in CSS pixels, at zoom 1. */
export const MIN_OFFICE_HEIGHT = 1024;

// Sizes in office units.
const DESK_W = 0.12 * TILE_W * ROOMY;
const DESK_H = (DESK_W * DESK_RECT[3]) / DESK_RECT[2];
const CHAIR_H = 216 * ROOMY;
const CHAIR_DROP = 72 * ROOMY;
const AGENT_H = 232 * ROOMY;
const AGENT_DROP = 34 * ROOMY;
const NPC_H = 303 * ROOMY;
/**
 * Character sheets (`public/characters/sheets`) are grids of equal cells. A figure
 * stands `pad` above its cell's bottom edge and is at most `figure` tall.
 * Agents: 8 directions, then asleep. NPCs: a row per direction, 4 walk frames then a standing pose.
 */
const AGENT_SHEET = { cols: 5, w: 288, h: 400, figure: 384, pad: 8 };
const NPC_SHEET = { cols: 5, w: 224, h: 304, figure: 288, pad: 8 };
const AGENT_CELL_H = (AGENT_H * AGENT_SHEET.h) / AGENT_SHEET.figure;
const AGENT_PAD = (AGENT_H * AGENT_SHEET.pad) / AGENT_SHEET.figure;
const NPC_CELL_H = (NPC_H * NPC_SHEET.h) / NPC_SHEET.figure;
const NPC_PAD = (NPC_H * NPC_SHEET.pad) / NPC_SHEET.figure;
const AGENT_ASLEEP_CELL = 8;
const NPC_WALK_FRAMES = 4;
/** The column after the walk frames: standing still, facing the row's direction. */
const NPC_STANDING_FRAME = 4;
/**
 * Movement is an occasional touch, not a bustle: seconds between one person
 * strolling to a new spot, and between gatherings of a few idle agents.
 */
const STROLL_EVERY = [50, 110] as const;
const HUDDLE_EVERY = [90, 180] as const;
const nextIn = ([least, most]: readonly [number, number]) => least + Math.random() * (most - least);
const NPC_SPEED = 150;
/** How far an NPC walks per frame of its walk cycle. */
const NPC_STRIDE = 40;
/** NPCs cross the hall along the open strip in front of the bottom rooms. */
const NPC_WALKWAY_Y = 2205;
const WALK_SPEED = 270;
const BASE_H = 936;
/** Where the window wall meets the carpet. */
const WINDOW_BOTTOM = (170 / BASE_H) * TILE_H;
const SKY = { drift: 0.5, height: WINDOW_BOTTOM + 24 };
// Light comes from the upper left. Every object gets a shadow made from its own outline.
const SHADOW = { pool: 0.34, contact: 0.4, cast: 0.13, reach: 0.15, lean: 0.12, blur: 14 };
const INK = "50, 30, 10";
const FONT = "Allo, -apple-system, system-ui, sans-serif";
const NO_OVERSCROLL: EdgeOverscroll = { left: 0, right: 0, top: 0, bottom: 0 };
/** The gap between frames while nothing is being dragged or zoomed, and how long that lasts after. */
const IDLE_FRAME_MS = 1000 / 30 - 2;
const INTERACTION_GRACE_MS = 400;
/** Dragging this far past an edge before the glow starts, in CSS pixels. */
const OVERSCROLL_DEAD_ZONE = 10;
/** How far one arrow key press pans, in CSS pixels, and one +/- press zooms. */
const KEY_PAN_STEP = 80;
const KEY_ZOOM_STEP = 0.1;
/** How many blurred outlines are kept; the least recently drawn goes first. */
const SHADOW_CACHE_SIZE = 150;
/** A picture that fails to load is tried again after 1s, 2s, 4s, then given up on. */
const IMAGE_ATTEMPTS = 4;
const IMAGE_RETRY_MS = 1000;

/** A picture and where its download stands. */
interface Picture {
  img: HTMLImageElement;
  state: "loading" | "loaded" | "failed";
  attempts: number;
}

type Sprite = readonly [HTMLImageElement, Rect];

/** Compass directions, clockwise from facing the viewer: S, SE, E, NE, N, NW, W, SW. */
type Dir = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
const SOUTH: Dir = 0;
const NORTH: Dir = 4;
/** A five-row NPC sheet holds S round to N; the other three directions are those mirrored. */
const NPC_ROWS: readonly (readonly [row: number, flip: boolean])[] = [
  [0, false],
  [1, false],
  [2, false],
  [3, false],
  [4, false],
  [3, true],
  [2, true],
  [1, true],
];

/** How far a gliding robot leans, in radians. */
const ROBOT_LEAN = 0.08;

/** Which side a direction heads to on screen: 1 for the right, -1 for the left, 0 straight up or down. */
function dirSide(dir: Dir): number {
  return dir === SOUTH || dir === NORTH ? 0 : dir < NORTH ? 1 : -1;
}

/** The direction of a step on screen, where +y is toward the viewer. */
function dirOf(dx: number, dy: number): Dir {
  // Eighths of a turn from east, clockwise on screen: 0 = E, 2 = S, ±4 = W, -2 = N.
  const turn = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  return ((10 - turn) % 8) as Dir;
}

function cellRect(sheet: { cols: number; w: number; h: number }, cell: number): Rect {
  return [(cell % sheet.cols) * sheet.w, Math.floor(cell / sheet.cols) * sheet.h, sheet.w, sheet.h];
}

interface Actor {
  data: OfficeAgent;
  seat: SeatSpot;
  deskKey: string;
  /** Where the agent is right now (its feet). */
  px: number;
  py: number;
  state: "desk" | "go" | "stay" | "back";
  path: Point[];
  way: Point[];
  dir: Dir;
  wait: number;
  phase: number;
  spot: GatherSpot | null;
  huddle: Huddle | null;
  text: string;
  sayUntil: number;
}

interface Huddle {
  place: GatherPlace;
  until: number;
  members: Actor[];
}

interface NpcSprite extends Point {
  data: OfficeNpc;
  /** The home spot it stands at, or is walking to. */
  spot: number;
  dir: Dir;
  path: Point[];
  /** How far it has walked on this stroll, to pick the walk frame. */
  walked: number;
}

type Thing =
  | { y: number; kind: "furniture"; piece: PlacedPiece }
  | { y: number; kind: "desk"; desk: DeskSpot }
  | { y: number; kind: "seat"; desk: DeskSpot; seatIdx: number }
  | { y: number; kind: "walker"; actor: Actor }
  | { y: number; kind: "npc"; npc: NpcSprite };

const rgb = (c: readonly number[], alpha = 1) =>
  `rgba(${Math.round(c[0] ?? 0)}, ${Math.round(c[1] ?? 0)}, ${Math.round(c[2] ?? 0)}, ${alpha})`;

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return hash;
}

function screenFor(agent: OfficeAgent): ScreenKind {
  if (agent.mood === "sleeping") return "off";
  if (agent.mood !== "working") return "docs";
  if (agent.character.includes("design")) return "design";
  if (agent.character.includes("qa") || agent.character.includes("security")) return "tests";
  if (agent.character.includes("reviewer") || agent.character.includes("ceo")) return "chat";
  if (agent.character.includes("architect")) return "docs";
  return "code";
}

/** Only agents with nothing to do leave their desks; one that needs the user stays put. */
function mayWander(agent: OfficeAgent): boolean {
  return agent.mood === "resting" || agent.mood === "sleeping";
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

export class OfficeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly objectLayer = document.createElement("canvas");
  private readonly og: CanvasRenderingContext2D;
  private readonly callbacks: OfficeRendererCallbacks;
  private readonly resizeObserver: ResizeObserver;
  private readonly abort = new AbortController();

  private readonly images = new Map<string, Picture>();
  private readonly retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly shadows = new Map<string, { soft: HTMLCanvasElement; grow: number }>();
  private readonly desks = new Map<number, DeskSpot[]>();
  private readonly huddles = new Map<GatherPlace, Huddle>();

  private actors: Actor[] = [];
  private actorBySeat = new Map<string, Actor>();
  private occupiedDesks = new Map<string, string>();
  private npcs: NpcSprite[] = [];
  private tiles = 1;
  private lanes: number[] = laneXs(1);

  private view = { x: 0, y: 0, zoom: 1 };
  private base = 1;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private chosenHour: number | null = null;

  private clock = 0;
  private lastFrame = 0;
  private lastInteractionAt = 0;
  private gatherAt = nextIn(HUDDLE_EVERY);
  private strollAt = nextIn(STROLL_EVERY);
  private chatterAt = 3;
  private frameHandle = 0;
  private ready = false;
  /** Something changed since the last drawn frame, so the next one must be drawn. */
  private dirty = true;
  private lastDrawnHour = -1;
  /** The time of day actually on screen: it only moves on once the new art has arrived. */
  private shownLight: OfficeLight | null = null;
  private dprQuery: MediaQueryList | null = null;
  private keyboardAgentIndex = -1;

  private drag: {
    pointerId: number;
    x: number;
    y: number;
    moved: number;
    wantX: number;
    wantY: number;
    /** A second finger came down: this is a gesture, not a click. */
    cancelled: boolean;
  } | null = null;
  private overscroll = NO_OVERSCROLL;
  private hoverAgentId: string | null = null;
  private hoverDeskKey: string | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: OfficeRendererCallbacks, zoom: number) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.view.zoom = zoom;
    const ctx = canvas.getContext("2d");
    const og = this.objectLayer.getContext("2d");
    if (!ctx || !og) throw new Error("The office needs a 2D canvas.");
    this.ctx = ctx;
    this.og = og;

    const { signal } = this.abort;
    canvas.addEventListener("pointerdown", this.onPointerDown, { signal });
    canvas.addEventListener("pointermove", this.onPointerMove, { signal });
    canvas.addEventListener("pointerup", this.onPointerUp, { signal });
    canvas.addEventListener("pointercancel", this.onPointerUp, { signal });
    canvas.addEventListener("pointerleave", this.onPointerLeave, { signal });
    canvas.addEventListener("wheel", this.onWheel, { signal, passive: false });
    canvas.addEventListener("keydown", this.onKeyDown, { signal });

    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(canvas);
    this.fit();
    this.frameHandle = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    cancelAnimationFrame(this.frameHandle);
    this.resizeObserver.disconnect();
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
    this.abort.abort();
    if (this.hoverAgentId !== null) this.callbacks.onHoverAgent(null);
  }

  // ---- Data from React ----

  setTileCount(tiles: number): void {
    const next = Math.max(1, tiles);
    if (next === this.tiles) return;
    this.tiles = next;
    this.lanes = laneXs(next);
    this.clampView();
    this.dirty = true;
  }

  setAgents(agents: readonly OfficeAgent[]): void {
    this.dirty = true;
    const before = new Map(this.actors.map((actor) => [actor.data.id, actor]));
    this.actorBySeat = new Map();
    this.occupiedDesks = new Map();
    this.actors = agents.map((data) => {
      const deskKey = `${data.tile}-${data.cluster}`;
      const seat = this.desksOf(data.tile)[data.cluster]!.seats[data.seatIdx]!;
      let actor = before.get(data.id);
      before.delete(data.id);
      const moved = actor !== undefined && (actor.seat.x !== seat.x || actor.seat.y !== seat.y);
      if (actor && moved) this.leaveHuddle(actor);
      if (!actor || moved) {
        actor = {
          data,
          seat,
          deskKey,
          px: seat.x,
          py: seat.y + AGENT_DROP,
          state: "desk",
          path: [],
          way: [],
          dir: seat.behindDesk ? SOUTH : NORTH,
          wait: 0,
          phase: ((hashString(data.id) % 1000) / 1000) * 6,
          spot: null,
          huddle: null,
          text: "",
          sayUntil: 0,
        };
      } else {
        actor.data = data;
        actor.seat = seat;
        actor.deskKey = deskKey;
        // An agent that gets something to do while away from its desk walks straight back.
        if (!mayWander(data) && (actor.state === "go" || actor.state === "stay"))
          this.sendBack(actor, 0);
      }
      this.actorBySeat.set(`${deskKey}-${data.seatIdx}`, actor);
      if (!this.occupiedDesks.has(deskKey)) this.occupiedDesks.set(deskKey, data.projectName);
      return actor;
    });
    // Whoever is gone leaves their gathering.
    for (const actor of before.values()) this.leaveHuddle(actor);
    if (this.hoverAgentId !== null && !this.actors.some((a) => a.data.id === this.hoverAgentId)) {
      this.hoverAgentId = null;
      this.callbacks.onHoverAgent(null);
    }
  }

  setNpcs(npcs: readonly OfficeNpc[]): void {
    this.dirty = true;
    // Someone already in the office keeps their place; only who they are may change.
    const before = new Map(this.npcs.map((npc) => [npc.data.id, npc]));
    this.npcs = npcs.map((data) => {
      const known = before.get(data.id);
      if (known) {
        known.data = data;
        return known;
      }
      return {
        data,
        ...npcHomeSpot(data.tile, data.spot),
        spot: data.spot,
        dir: SOUTH,
        path: [],
        walked: 0,
      };
    });
  }

  /** null follows the real clock. */
  setHour(hour: number | null): void {
    this.chosenHour = hour;
    this.dirty = true;
  }

  setZoom(zoom: number): void {
    if (zoom !== this.view.zoom) this.zoomAt(this.width / 2, this.height / 2, zoom, false);
  }

  /** Move the camera by CSS pixels. */
  panBy(dx: number, dy: number): void {
    this.lastInteractionAt = performance.now();
    const scale = this.base * this.view.zoom;
    this.view.x += dx / scale;
    this.view.y += dy / scale;
    this.clampView();
  }

  // ---- Camera ----

  private get officeWidth(): number {
    return this.tiles * TILE_W;
  }

  private fit(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.watchPixelRatio();
    const w = Math.round(this.width * this.dpr);
    const h = Math.round(this.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    // Checked on its own: a canvas handed over from an earlier renderer is already the right size.
    if (this.objectLayer.width !== w || this.objectLayer.height !== h) {
      this.objectLayer.width = w;
      this.objectLayer.height = h;
    }
    this.base = Math.max(this.height, MIN_OFFICE_HEIGHT) / TILE_H;
    this.clampView();
    this.dirty = true;
  }

  /**
   * Re-measures when the pixel ratio changes, as it does when the window moves to
   * another display or the page is zoomed, which does not always resize the canvas.
   */
  private watchPixelRatio(): void {
    const ratio = window.devicePixelRatio || 1;
    if (this.dprQuery?.media === `(resolution: ${ratio}dppx)`) return;
    this.dprQuery?.removeEventListener("change", this.onDprChange);
    this.dprQuery = window.matchMedia(`(resolution: ${ratio}dppx)`);
    this.dprQuery.addEventListener("change", this.onDprChange);
  }

  private readonly onDprChange = (): void => this.fit();

  private clampView(): void {
    this.dirty = true;
    const scale = this.base * this.view.zoom;
    const vw = this.width / scale;
    const vh = this.height / scale;
    const W = this.officeWidth;
    this.view.x = vw >= W ? (W - vw) / 2 : Math.max(0, Math.min(W - vw, this.view.x));
    this.view.y =
      vh >= TILE_H ? (TILE_H - vh) / 2 : Math.max(0, Math.min(TILE_H - vh, this.view.y));
  }

  private zoomAt(px: number, py: number, zoom: number, notify = true): void {
    this.lastInteractionAt = performance.now();
    const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)) * 100) / 100;
    if (next === this.view.zoom) return;
    const before = this.base * this.view.zoom;
    const anchorX = this.view.x + px / before;
    const anchorY = this.view.y + py / before;
    this.view.zoom = next;
    const after = this.base * next;
    this.view.x = anchorX - px / after;
    this.view.y = anchorY - py / after;
    this.clampView();
    if (notify) this.callbacks.onZoom(next);
  }

  private toOffice(event: PointerEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    const scale = this.base * this.view.zoom;
    return {
      x: this.view.x + (event.clientX - rect.left) / scale,
      y: this.view.y + (event.clientY - rect.top) / scale,
    };
  }

  // ---- Pointer ----

  private readonly onPointerDown = (event: PointerEvent): void => {
    // Only the main button drags or clicks: a right or ctrl-click opens nothing.
    if (event.pointerType === "mouse" && (event.button !== 0 || event.ctrlKey)) return;
    if (this.drag) {
      // A second finger turns this into a gesture: no click, and the drag carries on.
      if (event.pointerId !== this.drag.pointerId) this.drag.cancelled = true;
      return;
    }
    this.drag = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: 0,
      wantX: this.view.x,
      wantY: this.view.y,
      cancelled: false,
    };
    this.canvas.setPointerCapture(event.pointerId);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag) {
      this.updateHover(event);
      return;
    }
    if (event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.moved <= 4) return;
    this.canvas.style.cursor = "grabbing";
    // Keep where the drag wants the camera, so pulling past an edge can glow.
    const scale = this.base * this.view.zoom;
    drag.wantX -= dx / scale;
    drag.wantY -= dy / scale;
    this.view.x = drag.wantX;
    this.view.y = drag.wantY;
    this.clampView();
    const past = (wanted: number, actual: number) =>
      Math.max(0, (wanted - actual) * scale - OVERSCROLL_DEAD_ZONE);
    this.reportOverscroll({
      left: past(this.view.x, drag.wantX),
      right: past(drag.wantX, this.view.x),
      top: past(this.view.y, drag.wantY),
      bottom: past(drag.wantY, this.view.y),
    });
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    // Only the pointer that started the drag ends it.
    if (drag && event.pointerId !== drag.pointerId) return;
    const wasClick =
      drag !== null && drag.moved <= 4 && !drag.cancelled && event.type === "pointerup";
    this.drag = null;
    this.reportOverscroll(NO_OVERSCROLL);
    if (wasClick) {
      const hit = this.hitTest(this.toOffice(event));
      if (hit?.kind === "agent") this.callbacks.onClickAgent(hit.actor.data);
      else if (hit?.kind === "npc") this.callbacks.onClickNpc(hit.npc.data);
    }
    this.updateHover(event);
  };

  private readonly onPointerLeave = (): void => {
    if (this.drag) return;
    this.setHover(null, null);
    this.canvas.style.cursor = "grab";
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      // Also a trackpad pinch, which reports ctrlKey.
      const rect = this.canvas.getBoundingClientRect();
      const step = Math.abs(event.deltaY) > 50 ? 0.1 : 0.05;
      this.zoomAt(
        event.clientX - rect.left,
        event.clientY - rect.top,
        this.view.zoom + (event.deltaY > 0 ? -step : step),
      );
      return;
    }
    // A plain wheel only goes up and down: when the office already fits the
    // height, that moves along it instead.
    const fitsHeight = TILE_H * this.base * this.view.zoom <= this.height + 1;
    this.panBy(event.deltaX + (fitsHeight ? event.deltaY : 0), fitsHeight ? 0 : event.deltaY);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const pan: Record<string, readonly [number, number]> = {
      ArrowLeft: [-KEY_PAN_STEP, 0],
      ArrowRight: [KEY_PAN_STEP, 0],
      ArrowUp: [0, -KEY_PAN_STEP],
      ArrowDown: [0, KEY_PAN_STEP],
    };
    const step = pan[event.key];
    if (step) {
      this.panBy(step[0], step[1]);
    } else if (event.key === "+" || event.key === "=") {
      this.zoomAt(this.width / 2, this.height / 2, this.view.zoom + KEY_ZOOM_STEP);
    } else if (event.key === "-" || event.key === "_") {
      this.zoomAt(this.width / 2, this.height / 2, this.view.zoom - KEY_ZOOM_STEP);
    } else if (event.key === "]" || event.key === "[") {
      this.selectAgent(event.key === "]" ? 1 : -1);
    } else if (event.key === "Enter" || event.key === " ") {
      const actor = this.actors[this.keyboardAgentIndex];
      if (!actor) return;
      this.callbacks.onClickAgent(actor.data);
    } else {
      return;
    }
    event.preventDefault();
  };

  /** Picks the next or previous agent from the keyboard, shows its name and brings it into view. */
  private selectAgent(delta: number): void {
    const count = this.actors.length;
    if (count === 0) return;
    const from = this.keyboardAgentIndex < count ? this.keyboardAgentIndex : -1;
    this.keyboardAgentIndex = from < 0 && delta < 0 ? count - 1 : (from + delta + count) % count;
    const actor = this.actors[this.keyboardAgentIndex]!;
    this.setHover(actor.data.id, actor.state === "desk" ? actor.deskKey : null);
    const scale = this.base * this.view.zoom;
    this.lastInteractionAt = performance.now();
    this.view.x = actor.px - this.width / scale / 2;
    this.view.y = actor.py - AGENT_H / 2 - this.height / scale / 2;
    this.clampView();
    this.callbacks.onSelectAgent(actor.data);
  }

  private reportOverscroll(edges: EdgeOverscroll): void {
    const now = this.overscroll;
    if (
      now.left === edges.left &&
      now.right === edges.right &&
      now.top === edges.top &&
      now.bottom === edges.bottom
    ) {
      return;
    }
    this.overscroll = edges;
    this.callbacks.onOverscroll(edges);
  }

  private updateHover(event: PointerEvent): void {
    const point = this.toOffice(event);
    const hit = this.hitTest(point);
    if (hit?.kind === "agent")
      this.setHover(hit.actor.data.id, hit.actor.state === "desk" ? hit.actor.deskKey : null);
    else this.setHover(null, hit ? null : this.deskAt(point));
    this.canvas.style.cursor = hit ? "pointer" : "grab";
  }

  private setHover(agentId: string | null, deskKey: string | null): void {
    if (deskKey !== this.hoverDeskKey) this.dirty = true;
    this.hoverDeskKey = deskKey;
    if (agentId === this.hoverAgentId) return;
    this.dirty = true;
    this.hoverAgentId = agentId;
    this.callbacks.onHoverAgent(this.actors.find((a) => a.data.id === agentId)?.data ?? null);
  }

  /** The frontmost agent or NPC under a point. */
  private hitTest(
    p: Point,
  ): { kind: "agent"; actor: Actor } | { kind: "npc"; npc: NpcSprite } | null {
    let best: { kind: "agent"; actor: Actor } | { kind: "npc"; npc: NpcSprite } | null = null;
    let bestY = -Infinity;
    for (const actor of this.actors) {
      if (
        Math.abs(p.x - actor.px) < AGENT_H * 0.36 &&
        p.y < actor.py &&
        p.y > actor.py - AGENT_H &&
        actor.py > bestY
      ) {
        best = { kind: "agent", actor };
        bestY = actor.py;
      }
    }
    for (const npc of this.npcs) {
      if (
        Math.abs(p.x - npc.x) < NPC_H * 0.24 &&
        p.y < npc.y &&
        p.y > npc.y - NPC_H &&
        npc.y > bestY
      ) {
        best = { kind: "npc", npc };
        bestY = npc.y;
      }
    }
    return best;
  }

  /** The occupied desk under a point, if any. */
  private deskAt(p: Point): string | null {
    const tile = Math.floor(p.x / TILE_W);
    if (tile < 0 || tile >= this.tiles) return null;
    for (const desk of this.desksOf(tile)) {
      if (Math.abs(p.x - desk.x) < DESK_W / 2 && Math.abs(p.y - desk.y) < DESK_H / 2) {
        const key = `${desk.tile}-${desk.cluster}`;
        return this.occupiedDesks.has(key) ? key : null;
      }
    }
    return null;
  }

  // ---- Pictures ----

  /**
   * A picture, once it has loaded. Asking for it starts the download; one that fails is
   * tried again a few times, further apart each time, before it is given up on.
   */
  private image(url: string): HTMLImageElement | null {
    const known = this.images.get(url);
    if (known) return known.state === "loaded" ? known.img : null;
    this.load(url, 0);
    return null;
  }

  private load(url: string, attempts: number): void {
    const img = new Image();
    img.decoding = "async";
    const picture: Picture = { img, state: "loading", attempts };
    const { signal } = this.abort;
    img.addEventListener(
      "load",
      () => {
        picture.state = "loaded";
        this.dirty = true;
      },
      { signal },
    );
    img.addEventListener(
      "error",
      () => {
        picture.state = "failed";
        picture.attempts += 1;
        if (picture.attempts >= IMAGE_ATTEMPTS) {
          // Given up on: let the office draw without it.
          this.dirty = true;
          return;
        }
        const timer = setTimeout(
          () => {
            this.retryTimers.delete(timer);
            this.load(url, picture.attempts);
          },
          IMAGE_RETRY_MS * 2 ** (picture.attempts - 1),
        );
        this.retryTimers.add(timer);
      },
      { signal },
    );
    img.src = url;
    this.images.set(url, picture);
  }

  /** Whether a picture has finished loading, or failed for good after its retries. */
  private settled(url: string): boolean {
    if (this.image(url) !== null) return true;
    const picture = this.images.get(url);
    return picture?.state === "failed" && picture.attempts >= IMAGE_ATTEMPTS;
  }

  /** The building and the view outside for a time of day. */
  private lookUrls(light: OfficeLight): string[] {
    return [SHELL_URLS[light.from], SHELL_URLS[light.to], SKY_URLS[light.from], SKY_URLS[light.to]];
  }

  /**
   * The office appears all at once: nothing is drawn until the building, the
   * view outside and the furniture for this time of day have arrived.
   */
  private artReady(light: OfficeLight): boolean {
    if (this.ready) return true;
    const urls = [...this.lookUrls(light), DESK_SHEET_URL, ...KIT_SHEET_URLS];
    // Ask for every one before answering, so they download together.
    this.ready = urls.map((url) => this.settled(url)).every(Boolean);
    if (this.ready) {
      this.shownLight = light;
      this.callbacks.onReady();
    }
    return this.ready;
  }

  /**
   * The time of day to draw. A new one waits until its building and view have arrived,
   * so switching never flashes another time's art in between.
   */
  private lightToShow(light: OfficeLight): OfficeLight {
    const urls = this.lookUrls(light);
    // Ask for every one, so they download together.
    if (urls.map((url) => this.settled(url)).every(Boolean) || !this.shownLight) {
      this.shownLight = light;
    }
    return this.shownLight;
  }

  private whole(url: string): Sprite | null {
    const img = this.image(url);
    return img ? [img, [0, 0, img.naturalWidth, img.naturalHeight]] : null;
  }

  private part(url: string, rect: Rect): Sprite | null {
    const img = this.image(url);
    return img ? [img, rect] : null;
  }

  private pieceSprite(piece: PlacedPiece): Sprite | null {
    const art = pieceArt(piece.piece);
    return this.part(art.url, art.rect);
  }

  private agentSprite(agent: OfficeAgent, dir: Dir, asleep: boolean): Sprite | null {
    const cell = asleep && dir === SOUTH ? AGENT_ASLEEP_CELL : dir;
    return this.part(`/characters/sheets/${agent.character}.webp`, cellRect(AGENT_SHEET, cell));
  }

  /**
   * An NPC's current frame and whether to mirror it. A sheet with all eight directions is
   * read as is; an older five-row sheet mirrors its right-facing rows for the left.
   */
  private npcSprite(npc: NpcSprite): { sprite: Sprite; flip: boolean } | null {
    const img = this.image(`/characters/sheets/${npc.data.characterFile}.webp`);
    if (!img) return null;
    const frame =
      npc.path.length > 0
        ? Math.floor(npc.walked / NPC_STRIDE) % NPC_WALK_FRAMES
        : NPC_STANDING_FRAME;
    const allDirections = Math.round(img.naturalHeight / NPC_SHEET.h) >= 8;
    const [row, flip] = allDirections ? [npc.dir, false] : NPC_ROWS[npc.dir]!;
    return { sprite: [img, cellRect(NPC_SHEET, row * NPC_SHEET.cols + frame)], flip };
  }

  private desksOf(tile: number): DeskSpot[] {
    let desks = this.desks.get(tile);
    if (!desks) {
      desks = Array.from({ length: CLUSTERS_PER_TILE }, (_, cluster) => deskSpot(tile, cluster));
      this.desks.set(tile, desks);
    }
    return desks;
  }

  // ---- Shadows ----

  private shadowOf([img, rect]: Sprite): { soft: HTMLCanvasElement; grow: number } {
    const key = `${img.src}|${rect.join(",")}`;
    const cached = this.shadows.get(key);
    if (cached) {
      // Most recently used goes to the end, so the oldest is first to go.
      this.shadows.delete(key);
      this.shadows.set(key, cached);
      return cached;
    }
    const [sx, sy, sw, sh] = rect;
    const q = Math.min(1, 220 / Math.max(sw, sh));
    const pad = Math.ceil(SHADOW.blur * 3);
    const w = Math.ceil(sw * q);
    const h = Math.ceil(sh * q);
    // The outline, filled dark...
    const flat = document.createElement("canvas");
    flat.width = w;
    flat.height = h;
    const f = flat.getContext("2d")!;
    f.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    f.globalCompositeOperation = "source-in";
    f.fillStyle = "#1c1206";
    f.fillRect(0, 0, w, h);
    // ...and blurred.
    const soft = document.createElement("canvas");
    soft.width = w + pad * 2;
    soft.height = h + pad * 2;
    const g = soft.getContext("2d")!;
    blurInto(g, flat, pad, pad, SHADOW.blur);
    const made = { soft, grow: pad / q };
    this.shadows.set(key, made);
    if (this.shadows.size > SHADOW_CACHE_SIZE) {
      const oldest = this.shadows.keys().next().value;
      if (oldest !== undefined) this.shadows.delete(oldest);
    }
    return made;
  }

  /**
   * The shadow of an object standing with its bottom centre at (x, y): a soft
   * pool around its base, a faint one thrown in front of it, and a tight dark
   * patch where it touches the floor. Wall-hung objects just get a soft edge.
   */
  private castShadow(
    g: CanvasRenderingContext2D,
    sprite: Sprite,
    x: number,
    y: number,
    width: number,
    height: number,
    flip = false,
    onWall = false,
  ): void {
    const made = this.shadowOf(sprite);
    const [, , sw, sh] = sprite[1];
    const gx = (made.grow * width) / sw;
    const gy = (made.grow * height) / sh;
    const side = flip ? -1 : 1;
    g.save();
    g.translate(x, y);
    if (onWall) {
      g.globalAlpha = SHADOW.pool * 0.8;
      g.scale(side, 1);
      g.drawImage(
        made.soft,
        -width / 2 - gx + side * 9,
        -height - gy + 14,
        width + 2 * gx,
        height + 2 * gy,
      );
      g.restore();
      return;
    }
    g.save();
    g.globalAlpha = SHADOW.cast;
    g.transform(1, 0, -SHADOW.lean, -SHADOW.reach, 0, 0);
    g.scale(side, 1);
    g.drawImage(made.soft, -width / 2 - gx, -height - gy, width + 2 * gx, height + 2 * gy);
    g.restore();
    g.globalAlpha = SHADOW.pool;
    g.scale(side, 1);
    g.beginPath();
    g.rect(-width / 2 - gx, -height * 0.34, width + 2 * gx, height * 0.34 + gy + 30);
    g.clip();
    g.drawImage(made.soft, -width / 2 - gx, -height - gy + 12, width + 2 * gx, height + 2 * gy);
    g.restore();
    softShadow(g, x, y - 3, width * 0.5, Math.max(9, width * 0.075), SHADOW.contact);
  }

  // ---- Life ----

  private huddleOf(place: GatherPlace): Huddle {
    let huddle = this.huddles.get(place);
    if (!huddle) {
      huddle = { place, until: 0, members: [] };
      this.huddles.set(place, huddle);
    }
    return huddle;
  }

  private leaveHuddle(actor: Actor): void {
    const huddle = actor.huddle;
    if (!huddle) return;
    huddle.members = huddle.members.filter((member) => member !== actor);
    // The spot rests a while before it is used again.
    if (huddle.members.length === 0) huddle.until = this.clock + 12 + Math.random() * 20;
    actor.huddle = null;
  }

  /** Walk back to the desk the way the agent came. */
  private sendBack(actor: Actor, wait: number): void {
    const walked =
      actor.state === "stay"
        ? actor.way.slice(0, -1)
        : actor.way.slice(0, actor.way.length - actor.path.length);
    actor.path = [...walked.toReversed(), { x: actor.seat.x, y: actor.seat.y + AGENT_DROP }];
    actor.state = "back";
    actor.wait = wait;
    actor.sayUntil = 0;
    this.leaveHuddle(actor);
  }

  private startHuddle(huddle: Huddle): void {
    const { place } = huddle;
    const free = this.actors
      .filter((a) => a.state === "desk" && mayWander(a.data) && Math.abs(a.seat.x - place.x) < 2600)
      .map((actor) => ({
        actor,
        rank: Math.abs(actor.seat.x - place.x) + (Math.random() - 0.5) * 1400,
      }))
      .toSorted((a, b) => a.rank - b.rank);
    const size = Math.min(free.length, place.spots.length, 2 + Math.floor(Math.random() * 2));
    if (size < 2) return;
    huddle.until = this.clock + 26 + Math.random() * 26;
    huddle.members = free.slice(0, size).map(({ actor }) => actor);
    huddle.members.forEach((actor, i) => {
      const spot = place.spots[i]!;
      actor.huddle = huddle;
      actor.spot = spot;
      actor.way = wayTo(actor.seat, place, spot, this.lanes);
      actor.path = actor.way.slice();
      actor.state = "go";
      actor.sayUntil = 0;
    });
  }

  private moveActors(
    dt: number,
    left: number,
    right: number,
    firstTile: number,
    lastTile: number,
  ): void {
    if (this.clock > this.gatherAt) {
      // Now and then start a gathering near what is on screen, while most agents stay at work.
      this.gatherAt = this.clock + nextIn(HUDDLE_EVERY);
      const near = this.actors.filter((a) => a.seat.x > left - 1500 && a.seat.x < right + 1500);
      const out = near.filter((a) => a.state !== "desk").length;
      const open: Huddle[] = [];
      for (let tile = firstTile; tile <= lastTile; tile++) {
        for (const place of tileLayout(tile).gather) {
          const huddle = this.huddleOf(place);
          if (
            huddle.until < this.clock &&
            huddle.members.length === 0 &&
            place.x > left - 800 &&
            place.x < right + 800
          ) {
            open.push(huddle);
          }
        }
      }
      const chosen = open[Math.floor(Math.random() * open.length)];
      // One gathering at a time: the office is mostly still.
      if (chosen && out === 0) this.startHuddle(chosen);
    }
    for (const huddle of this.huddles.values()) {
      if (
        huddle.members.length > 0 &&
        huddle.until < this.clock &&
        huddle.members.every((a) => a.state === "stay")
      ) {
        [...huddle.members].forEach((actor, i) => this.sendBack(actor, i * 0.7));
      }
    }
    for (const actor of this.actors) {
      if (actor.state === "desk" || actor.path.length === 0) continue;
      if (actor.wait > 0) {
        actor.wait -= dt;
        continue;
      }
      let step = WALK_SPEED * dt;
      while (step > 0 && actor.path.length > 0) {
        const to = actor.path[0]!;
        const dx = to.x - actor.px;
        const dy = to.y - actor.py;
        const far = Math.hypot(dx, dy);
        if (far > 1) actor.dir = dirOf(dx, dy);
        if (far <= step) {
          actor.px = to.x;
          actor.py = to.y;
          actor.path.shift();
          step -= far;
        } else {
          actor.px += (dx / far) * step;
          actor.py += (dy / far) * step;
          step = 0;
        }
      }
      if (actor.path.length === 0) {
        if (actor.state === "go" && actor.spot) {
          actor.state = "stay";
          actor.dir = actor.spot.face === "front" ? SOUTH : NORTH;
        } else {
          actor.state = "desk";
          actor.spot = null;
          actor.dir = actor.seat.behindDesk ? SOUTH : NORTH;
        }
      }
    }
  }

  /**
   * Now and then an NPC on screen strolls to another free spot on its tile: down
   * to the walkway in front of the bottom rooms, along it, and up to the spot.
   */
  private moveNpcs(dt: number, left: number, right: number): void {
    if (this.clock > this.strollAt) {
      this.strollAt = this.clock + nextIn(STROLL_EVERY);
      const idle = this.npcs.filter(
        (npc) => npc.path.length === 0 && npc.x > left - 300 && npc.x < right + 300,
      );
      const npc = idle[Math.floor(Math.random() * idle.length)];
      if (npc) {
        const taken = new Set(
          this.npcs.filter((other) => other.data.tile === npc.data.tile).map((other) => other.spot),
        );
        const free = NPC_HOME_SPOTS.map((_, spot) => spot).filter((spot) => !taken.has(spot));
        const spot = free[Math.floor(Math.random() * free.length)];
        if (spot !== undefined) {
          const to = npcHomeSpot(npc.data.tile, spot);
          npc.spot = spot;
          npc.walked = 0;
          npc.path = [{ x: npc.x, y: NPC_WALKWAY_Y }, { x: to.x, y: NPC_WALKWAY_Y }, to];
        }
      }
    }
    for (const npc of this.npcs) {
      let step = NPC_SPEED * dt;
      while (step > 0 && npc.path.length > 0) {
        const to = npc.path[0]!;
        const dx = to.x - npc.x;
        const dy = to.y - npc.y;
        const far = Math.hypot(dx, dy);
        if (far > 1) npc.dir = dirOf(dx, dy);
        const moved = Math.min(far, step);
        if (far <= step) {
          npc.x = to.x;
          npc.y = to.y;
          npc.path.shift();
        } else {
          npc.x += (dx / far) * step;
          npc.y += (dy / far) * step;
        }
        npc.walked += moved;
        step -= moved;
        // Arrived: turn back to face the room.
        if (npc.path.length === 0) npc.dir = SOUTH;
      }
    }
  }

  /** Every few seconds someone in a gathering on screen says something. */
  private chatter(left: number, right: number): void {
    if (this.clock < this.chatterAt) return;
    this.chatterAt = this.clock + 2.5 + Math.random() * 4;
    const talking = this.actors.filter(
      (a) => a.state === "stay" && a.sayUntil < this.clock && a.px > left && a.px < right,
    );
    const speaker = talking[Math.floor(Math.random() * talking.length)];
    if (!speaker) return;
    speaker.text = HUDDLE_LINES[Math.floor(Math.random() * HUDDLE_LINES.length)]!;
    speaker.sayUntil = this.clock + 3.6;
  }

  // ---- Drawing ----

  private hourNow(): number {
    if (this.chosenHour !== null) return this.chosenHour;
    const now = new Date();
    return now.getHours() + now.getMinutes() / 60;
  }

  private drawSkyline(
    g: CanvasRenderingContext2D,
    light: OfficeLight,
    left: number,
    right: number,
  ): void {
    const paint = (look: DayLook, alpha: number) => {
      const img = this.image(SKY_URLS[look]) ?? this.image(SKY_URLS.day);
      if (!img || alpha <= 0) return;
      const scale = img.naturalHeight / SKY.height;
      const span = img.naturalWidth / scale;
      // Being far away, the city drifts past more slowly than the room, and never runs out.
      const drift = Math.min(
        SKY.drift,
        (span - (right - left)) / Math.max(1, this.officeWidth - (right - left)),
      );
      g.globalAlpha = alpha;
      g.drawImage(
        img,
        left * drift * scale,
        0,
        (right - left) * scale,
        img.naturalHeight,
        left,
        0,
        right - left,
        SKY.height,
      );
    };
    g.save();
    paint(light.from, 1);
    paint(light.to, light.mix);
    g.restore();
  }

  /** One tile of the building, from the painting (or two) for this time of day. */
  private drawBuilding(g: CanvasRenderingContext2D, tile: number, light: OfficeLight): void {
    const paint = (look: DayLook, alpha: number) => {
      const img = this.image(SHELL_URLS[look]) ?? this.image(SHELL_URLS.day);
      if (!img || alpha <= 0) return;
      g.save();
      g.globalAlpha = alpha;
      // Each tile overlaps its neighbours a little and leaves out the painting's
      // outermost pixels, so no line shows where two meet.
      const trim = 3;
      const lap = 4;
      if (isTileFlipped(tile)) {
        g.translate((tile + 1) * TILE_W, 0);
        g.scale(-1, 1);
        g.drawImage(
          img,
          trim,
          0,
          img.naturalWidth - trim * 2,
          img.naturalHeight,
          -lap,
          0,
          TILE_W + lap * 2,
          TILE_H,
        );
      } else {
        g.drawImage(
          img,
          trim,
          0,
          img.naturalWidth - trim * 2,
          img.naturalHeight,
          tile * TILE_W - lap,
          0,
          TILE_W + lap * 2,
          TILE_H,
        );
      }
      g.restore();
    };
    paint(light.from, 1);
    paint(light.to, light.mix);
    if (light.sun <= 0.01) return;
    // By day, sunlight through each pane falls across the carpet and onto the hall
    // floor, slanting one way in the morning and the other in the afternoon.
    const x = tile * TILE_W;
    const reach = 800 + 500 * Math.abs(light.lean);
    const slant = light.lean * reach * 0.7;
    g.save();
    g.globalCompositeOperation = "screen";
    for (let pane = 0; pane < 12; pane++) {
      const paneLeft = x + (pane * TILE_W) / 12 + 60;
      const width = TILE_W / 12 - 120;
      const shaft = g.createLinearGradient(0, WINDOW_BOTTOM, 0, WINDOW_BOTTOM + reach);
      shaft.addColorStop(0, rgb([255, 240, 205], 0.16 * light.sun));
      shaft.addColorStop(1, rgb([255, 240, 205], 0));
      g.fillStyle = shaft;
      g.beginPath();
      g.moveTo(paneLeft, WINDOW_BOTTOM);
      g.lineTo(paneLeft + width, WINDOW_BOTTOM);
      g.lineTo(paneLeft + width + slant, WINDOW_BOTTOM + reach);
      g.lineTo(paneLeft + slant, WINDOW_BOTTOM + reach);
      g.fill();
    }
    g.restore();
  }

  /** The size a kit piece is drawn at, fitted into its measured box without distorting it much. */
  private fitted(piece: PlacedPiece, [, rect]: Sprite): [number, number] {
    let kx = piece.width / rect[2];
    let ky = piece.height / rect[3];
    if (kx > ky * 1.12) kx = ky * 1.12;
    else if (ky > kx * 1.12) ky = kx * 1.12;
    return [rect[2] * kx, rect[3] * ky];
  }

  private drawPlaced(g: CanvasRenderingContext2D, piece: PlacedPiece, sprite: Sprite): void {
    const [width, height] = this.fitted(piece, sprite);
    drawSprite(g, sprite, piece.x, piece.y, width, height, piece.flip);
  }

  private readonly frame = (ms: number): void => {
    this.frameHandle = requestAnimationFrame(this.frame);
    // Everything that moves on its own is slow, so 30 frames a second is plenty until the
    // camera moves; then every frame is drawn so dragging and zooming stay smooth.
    const interacting = this.drag !== null || ms - this.lastInteractionAt < INTERACTION_GRACE_MS;
    if (!interacting && this.lastFrame !== 0 && ms - this.lastFrame < IDLE_FRAME_MS) return;
    const dt = Math.max(0, Math.min(0.05, (ms - (this.lastFrame || ms)) / 1000 || 0.016));
    this.lastFrame = ms;
    this.clock += dt;
    if (this.width === 0 || this.height === 0) return;

    const { ctx, og, view, clock } = this;
    const scale = this.base * view.zoom;
    const k = scale * this.dpr;
    const left = view.x;
    const right = view.x + this.width / scale;
    const firstTile = Math.max(0, Math.floor(left / TILE_W));
    const lastTile = Math.min(this.tiles - 1, Math.floor(right / TILE_W));
    const hour = this.hourNow();
    const wanted = lightAt(hour);
    if (!this.artReady(wanted)) return;
    const light = this.lightToShow(wanted);

    this.moveActors(dt, left, right, firstTile, lastTile);
    this.moveNpcs(dt, left, right);
    this.chatter(left, right);

    // A still scene is not drawn again until something changes.
    if (hour !== this.lastDrawnHour) this.dirty = true;
    if (!this.dirty && !interacting && !this.animates(left, right)) return;
    this.dirty = false;
    this.lastDrawnHour = hour;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#1c1814";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(k, 0, 0, k, -view.x * k, -view.y * k);
    ctx.imageSmoothingQuality = "high";

    this.drawSkyline(ctx, light, Math.max(0, left), Math.min(this.officeWidth, right));
    for (let tile = firstTile; tile <= lastTile; tile++) this.drawBuilding(ctx, tile, light);

    // Everything standing in the building goes on its own layer, so it can be
    // toned for the time of day without touching the painting underneath.
    og.setTransform(1, 0, 0, 1, 0, 0);
    og.clearRect(0, 0, this.objectLayer.width, this.objectLayer.height);
    og.setTransform(k, 0, 0, k, -view.x * k, -view.y * k);
    og.imageSmoothingQuality = "high";

    // Everything in view, sorted from the back of the room to the front. Rugs and
    // wall-hung pieces go down first, since nothing is ever behind them.
    const inView = (x: number) => x > left - 500 && x < right + 500;
    const things: Thing[] = [];
    for (
      let tile = Math.max(0, firstTile - 1);
      tile <= Math.min(this.tiles - 1, lastTile + 1);
      tile++
    ) {
      const { placed } = tileLayout(tile);
      for (const layer of ["floor", "wall"] as const) {
        for (const piece of placed) {
          if (piece.layer !== layer || !inView(piece.x)) continue;
          const sprite = this.pieceSprite(piece);
          if (!sprite) continue;
          if (layer === "wall")
            this.castShadow(
              og,
              sprite,
              piece.x,
              piece.y,
              ...this.fitted(piece, sprite),
              piece.flip,
              true,
            );
          this.drawPlaced(og, piece, sprite);
        }
      }
      for (const piece of placed)
        if (piece.layer === "room" && inView(piece.x))
          things.push({ y: piece.y, kind: "furniture", piece });
      for (const desk of this.desksOf(tile)) {
        if (!inView(desk.x)) continue;
        things.push({ y: desk.y, kind: "desk", desk });
        desk.seats.forEach((seat, seatIdx) =>
          things.push({ y: seat.y, kind: "seat", desk, seatIdx }),
        );
      }
    }
    for (const actor of this.actors)
      if (actor.state !== "desk" && inView(actor.px))
        things.push({ y: actor.py, kind: "walker", actor });
    for (const npc of this.npcs) if (inView(npc.x)) things.push({ y: npc.y, kind: "npc", npc });
    things.sort((a, b) => a.y - b.y);

    const deskSprite = this.part(DESK_SHEET_URL, DESK_RECT);
    const chairFront = this.part(DESK_SHEET_URL, CHAIR_FRONT_RECT);
    const chairBack = this.part(DESK_SHEET_URL, CHAIR_BACK_RECT);
    const seated = (desk: DeskSpot, seatIdx: number): Actor | null => {
      const actor = this.actorBySeat.get(`${desk.tile}-${desk.cluster}-${seatIdx}`);
      return actor && actor.state === "desk" ? actor : null;
    };
    // A seated agent turns to face whoever points at it.
    const seatedSprite = (actor: Actor) =>
      this.agentSprite(
        actor.data,
        actor.data.id === this.hoverAgentId ? SOUTH : actor.dir,
        actor.data.mood === "sleeping",
      );

    // All the shadows first, so they fall on the floor and never on another object.
    for (const thing of things) {
      if (thing.kind === "furniture") {
        const sprite = this.pieceSprite(thing.piece);
        if (sprite)
          this.castShadow(
            og,
            sprite,
            thing.piece.x,
            thing.piece.y,
            ...this.fitted(thing.piece, sprite),
            thing.piece.flip,
          );
      } else if (thing.kind === "desk") {
        if (deskSprite)
          this.castShadow(
            og,
            deskSprite,
            thing.desk.x,
            thing.desk.y + DESK_H / 2,
            DESK_W,
            DESK_H,
            thing.desk.flipped,
          );
      } else if (thing.kind === "walker") {
        const sprite = this.agentSprite(thing.actor.data, thing.actor.dir, false);
        if (sprite)
          this.castShadow(
            og,
            sprite,
            thing.actor.px,
            thing.actor.py + 4 + AGENT_PAD,
            widthOf(sprite, AGENT_CELL_H),
            AGENT_CELL_H,
          );
      } else if (thing.kind === "npc") {
        const frame = this.npcSprite(thing.npc);
        if (frame)
          this.castShadow(
            og,
            frame.sprite,
            thing.npc.x,
            thing.npc.y + NPC_PAD,
            widthOf(frame.sprite, NPC_CELL_H),
            NPC_CELL_H,
            frame.flip,
          );
      } else {
        const seat = thing.desk.seats[thing.seatIdx]!;
        const actor = seated(thing.desk, thing.seatIdx);
        if (actor) {
          const sprite = seatedSprite(actor);
          if (sprite)
            this.castShadow(
              og,
              sprite,
              seat.x,
              seat.y + AGENT_DROP + 4 + AGENT_PAD,
              widthOf(sprite, AGENT_CELL_H),
              AGENT_CELL_H,
            );
        } else {
          const sprite = seat.behindDesk ? chairFront : chairBack;
          if (sprite)
            this.castShadow(
              og,
              sprite,
              seat.x,
              seat.y + CHAIR_DROP,
              widthOf(sprite, CHAIR_H),
              CHAIR_H,
            );
        }
      }
    }

    for (const thing of things) {
      if (thing.kind === "furniture") {
        const sprite = this.pieceSprite(thing.piece);
        if (sprite) this.drawPlaced(og, thing.piece, sprite);
      } else if (thing.kind === "desk") {
        const desk = thing.desk;
        if (!deskSprite) continue;
        og.save();
        og.translate(desk.x, desk.y);
        if (desk.flipped) og.scale(-1, 1);
        const [img, [sx, sy, sw, sh]] = deskSprite;
        og.drawImage(img, sx, sy, sw, sh, -DESK_W / 2, -DESK_H / 2, DESK_W, DESK_H);
        // What each agent sitting in front of the desk has on screen.
        desk.seats.forEach((seat, seatIdx) => {
          if (seat.behindDesk) return;
          const actor = seated(desk, seatIdx);
          const [fx, fy, fw, fh] = DESK_SCREENS[seat.screenIndex];
          og.save();
          og.translate(-DESK_W / 2 + fx * DESK_W, -DESK_H / 2 + fy * DESK_H);
          og.scale((fw * DESK_W) / 100, (fh * DESK_H) / 60);
          og.beginPath();
          og.rect(0, 0, 100, 60);
          og.clip();
          SCREEN_PAINTERS[actor ? screenFor(actor.data) : "off"](og, clock + seat.x);
          og.restore();
        });
        og.restore();
      } else if (thing.kind === "walker") {
        // An agent on its feet: gliding along, or standing in a gathering.
        const actor = thing.actor;
        const moving = actor.path.length > 0 && actor.wait <= 0;
        const bob = (moving ? 7 : 4) * Math.sin(clock * (moving ? 7 : 1.8) + actor.phase);
        const sprite = this.agentSprite(actor.data, actor.dir, false);
        // Robots hover rather than step, so a glide leans them into its direction.
        const tilt = moving ? ROBOT_LEAN * dirSide(actor.dir) : 0;
        if (sprite)
          drawSprite(
            og,
            sprite,
            actor.px,
            actor.py - 6 + bob + AGENT_PAD,
            widthOf(sprite, AGENT_CELL_H),
            AGENT_CELL_H,
            false,
            tilt,
          );
      } else if (thing.kind === "npc") {
        const frame = this.npcSprite(thing.npc);
        if (frame)
          drawSprite(
            og,
            frame.sprite,
            thing.npc.x,
            thing.npc.y + NPC_PAD,
            widthOf(frame.sprite, NPC_CELL_H),
            NPC_CELL_H,
            frame.flip,
          );
      } else {
        const seat = thing.desk.seats[thing.seatIdx]!;
        const actor = seated(thing.desk, thing.seatIdx);
        if (!actor) {
          // Nobody here: just the chair. Behind the desks its front shows; on this side, its back.
          const sprite = seat.behindDesk ? chairFront : chairBack;
          if (sprite)
            drawSprite(og, sprite, seat.x, seat.y + CHAIR_DROP, widthOf(sprite, CHAIR_H), CHAIR_H);
          continue;
        }
        // Working agents bob, awake ones hover, resting and sleeping ones sit still.
        const mood = actor.data.mood;
        const bob =
          mood === "working"
            ? 6 * Math.sin(clock * 3.2 + actor.phase)
            : mood === "active"
              ? 5 * Math.sin(clock * 1.6 + actor.phase)
              : 0;
        const sprite = seatedSprite(actor);
        if (sprite)
          drawSprite(
            og,
            sprite,
            seat.x,
            actor.py - 6 + bob + AGENT_PAD,
            widthOf(sprite, AGENT_CELL_H),
            AGENT_CELL_H,
          );
      }
    }

    // Tone the layer for the time of day, lay it over the building, then add what glows.
    og.setTransform(1, 0, 0, 1, 0, 0);
    og.globalCompositeOperation = "source-atop";
    og.fillStyle = rgb(light.tone, light.tone[3]);
    og.fillRect(0, 0, this.objectLayer.width, this.objectLayer.height);
    og.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.objectLayer, 0, 0);
    ctx.restore();
    this.drawGlows(ctx, light, things);
    this.drawLabels(ctx, inView, left, right);
  };

  /**
   * Whether anything in view moves on its own. Every agent does (bobbing, its screen,
   * sleeping z's), and so does a walking NPC; standing NPCs and furniture do not.
   */
  private animates(left: number, right: number): boolean {
    const inView = (x: number) => x > left - 500 && x < right + 500;
    return (
      this.actors.some((actor) => inView(actor.px)) ||
      this.npcs.some((npc) => npc.path.length > 0 && inView(npc.x))
    );
  }

  /** Things that shine by themselves once it gets dark: floor lamps and screens. */
  private drawGlows(
    g: CanvasRenderingContext2D,
    light: OfficeLight,
    things: readonly Thing[],
  ): void {
    if (light.glow <= 0.01) return;
    g.save();
    g.globalCompositeOperation = "screen";
    for (const thing of things) {
      if (thing.kind === "furniture" && thing.piece.piece === "lamp") {
        lightPool(
          g,
          thing.piece.x,
          thing.piece.y - thing.piece.height * 0.8,
          190,
          0.8,
          [255, 222, 170],
          0.5 * light.glow,
        );
      } else if (thing.kind === "seat") {
        const seat = thing.desk.seats[thing.seatIdx]!;
        const actor = this.actorBySeat.get(
          `${thing.desk.tile}-${thing.desk.cluster}-${thing.seatIdx}`,
        );
        if (!seat.behindDesk && actor?.state === "desk" && actor.data.mood !== "sleeping") {
          lightPool(g, seat.x, thing.desk.y - 50, 120, 0.8, [170, 205, 255], 0.26 * light.glow);
        }
      }
    }
    g.restore();
  }

  /** Text over the scene: what working agents are doing, speech, names, project labels. */
  private drawLabels(
    g: CanvasRenderingContext2D,
    inView: (x: number) => boolean,
    left: number,
    right: number,
  ): void {
    const { clock } = this;
    for (const actor of this.actors) {
      if (!inView(actor.px)) continue;
      // No label for someone whose picture has not arrived yet.
      if (!this.agentSprite(actor.data, SOUTH, false)) continue;
      const head = actor.py - AGENT_H;
      const hovered = actor.data.id === this.hoverAgentId;
      if (hovered) {
        pill(
          g,
          actor.px,
          head - 12,
          truncate(`${actor.data.name} · ${actor.data.title}`, 44),
          "rgba(28, 24, 20, 0.86)",
          left,
          right,
        );
      } else if (actor.sayUntil > clock) {
        speechBubble(g, actor.px, head - 14, actor.text, left, right);
      } else if (
        actor.state === "desk" &&
        actor.data.mood === "working" &&
        actor.data.message &&
        this.hoverDeskKey === null
      ) {
        const float = 6 * Math.sin(clock * 3.2 + actor.phase);
        pill(
          g,
          actor.px,
          head - 16 + float,
          `${actor.data.message}…`,
          "rgba(28, 24, 20, 0.62)",
          left,
          right,
          26,
        );
      } else if (actor.state === "desk" && actor.data.mood === "sleeping") {
        sleepingZs(g, actor.px, head + 34, clock + actor.phase);
      }
    }
    if (this.hoverDeskKey !== null) {
      const name = this.occupiedDesks.get(this.hoverDeskKey);
      const [tile, cluster] = this.hoverDeskKey.split("-").map(Number);
      const desk =
        tile !== undefined && cluster !== undefined ? this.desksOf(tile)[cluster] : undefined;
      if (name && desk)
        pill(g, desk.x, desk.y + 8, truncate(name, 36), "rgba(28, 24, 20, 0.78)", left, right);
    }
  }
}

// ---- Canvas helpers ----

/** How wide a sprite is when drawn a given height. */
function widthOf([, rect]: Sprite, height: number): number {
  return (height * rect[2]) / rect[3];
}

let canvasFilterWorks: boolean | null = null;

/** Whether this browser applies `filter` on a 2D canvas. Safari ignores it, so test it. */
function supportsCanvasFilter(): boolean {
  if (canvasFilterWorks !== null) return canvasFilterWorks;
  const probe = document.createElement("canvas");
  probe.width = 9;
  probe.height = 9;
  const g = probe.getContext("2d", { willReadFrequently: true });
  if (!g) return (canvasFilterWorks = false);
  g.filter = "blur(2px)";
  g.fillStyle = "#000";
  g.fillRect(4, 4, 1, 1);
  // Only a blur spreads the dot onto its neighbour.
  canvasFilterWorks = (g.getImageData(2, 4, 1, 1).data[3] ?? 0) > 0;
  return canvasFilterWorks;
}

/**
 * Draws `source` blurred by about `radius` pixels. Without canvas filters it shrinks the
 * picture and smooths it back up, twice, which reads as the same soft edge.
 */
function blurInto(
  g: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  x: number,
  y: number,
  radius: number,
): void {
  if (supportsCanvasFilter()) {
    g.filter = `blur(${radius}px)`;
    g.drawImage(source, x, y);
    g.filter = "none";
    return;
  }
  const shrink = Math.max(2, radius / 2);
  const padded = document.createElement("canvas");
  padded.width = g.canvas.width;
  padded.height = g.canvas.height;
  padded.getContext("2d")!.drawImage(source, x, y);
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.round(padded.width / shrink));
  small.height = Math.max(1, Math.round(padded.height / shrink));
  const s = small.getContext("2d")!;
  s.imageSmoothingQuality = "high";
  s.drawImage(padded, 0, 0, small.width, small.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(small, 0, 0, padded.width, padded.height);
}

/** Draw a sprite with its bottom centre at (x, y), leaning `tilt` radians from upright. */
function drawSprite(
  g: CanvasRenderingContext2D,
  [img, [sx, sy, sw, sh]]: Sprite,
  x: number,
  y: number,
  width: number,
  height: number,
  flip = false,
  tilt = 0,
): void {
  g.save();
  g.translate(x, y);
  if (tilt !== 0) g.rotate(tilt);
  if (flip) g.scale(-1, 1);
  g.drawImage(img, sx, sy, sw, sh, -width / 2, -height, width, height);
  g.restore();
}

function softShadow(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  strength: number,
): void {
  g.save();
  g.translate(x, y);
  g.scale(1, ry / rx);
  const fade = g.createRadialGradient(0, 0, rx * 0.2, 0, 0, rx);
  fade.addColorStop(0, `rgba(${INK}, ${strength})`);
  fade.addColorStop(1, `rgba(${INK}, 0)`);
  g.fillStyle = fade;
  g.beginPath();
  g.arc(0, 0, rx, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function lightPool(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  squash: number,
  colour: readonly number[],
  strength: number,
): void {
  if (strength <= 0.004) return;
  g.save();
  g.translate(x, y);
  g.scale(1, squash);
  const fade = g.createRadialGradient(0, 0, 0, 0, 0, radius);
  fade.addColorStop(0, rgb(colour, strength));
  fade.addColorStop(1, rgb(colour, 0));
  g.fillStyle = fade;
  g.beginPath();
  g.arc(0, 0, radius, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

/** A rounded label centred on x with its bottom at y, kept inside what is on screen. */
function pill(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  colour: string,
  left: number,
  right: number,
  size = 30,
): void {
  g.font = `600 ${size}px ${FONT}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const height = size * 1.8;
  const width = g.measureText(label).width + size * 1.4;
  const cx = Math.max(left + width / 2 + 16, Math.min(right - width / 2 - 16, x));
  g.fillStyle = colour;
  g.beginPath();
  g.roundRect(cx - width / 2, y - height, width, height, height / 2);
  g.fill();
  g.fillStyle = "rgba(255, 255, 255, 0.95)";
  g.fillText(label, cx, y - height / 2 + 1);
}

function speechBubble(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  left: number,
  right: number,
): void {
  g.font = `600 30px ${FONT}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  const width = Math.max(100, g.measureText(text).width + 52);
  const cx = Math.max(left + width / 2 + 16, Math.min(right - width / 2 - 16, x));
  softShadow(g, cx, y + 10, width * 0.55, 28, 0.3);
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.roundRect(cx - width / 2, y - 66, width, 66, 26);
  g.fill();
  g.beginPath();
  g.moveTo(cx - 14, y - 4);
  g.lineTo(cx + 14, y - 4);
  g.lineTo(cx, y + 16);
  g.fill();
  g.fillStyle = "#2a2340";
  g.fillText(text, cx, y - 32);
}

/** Three small z's rising from a sleeping agent, one after another. */
function sleepingZs(g: CanvasRenderingContext2D, x: number, y: number, time: number): void {
  g.save();
  g.font = `italic 700 36px ${FONT}`;
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.shadowColor = "rgba(0, 0, 0, 0.6)";
  g.shadowBlur = 5;
  g.shadowOffsetY = 2;
  for (let i = 0; i < 3; i++) {
    const t = ((time + i) / 3) % 1;
    const fade = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
    const size = 0.6 + 0.55 * t;
    g.save();
    g.globalAlpha = Math.max(0, fade) * 0.9;
    g.translate(x + t * 46, y - t * 100);
    g.scale(size, size);
    g.fillStyle = "#ffffff";
    g.fillText("z", 0, 0);
    g.restore();
  }
  g.restore();
}
