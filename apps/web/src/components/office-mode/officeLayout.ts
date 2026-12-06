/**
 * Pure layout for the office: where the furniture, desks, seats and gathering
 * spots of each tile are, how to walk between them, and the light at each hour.
 *
 * Everything is in office units: one tile is TILE_W × TILE_H, tile n starts at
 * x = n × TILE_W. Every second tile is mirrored so the building's edges meet.
 */
import {
  BACK_ROOM_COUNT,
  BASE_H,
  BASE_W,
  BOTTOM_ROOM_END,
  DAY_PHASES,
  FIRST_PLANTS,
  NPC_HOME_SPOTS,
  PLANT_KINDS,
  PLANT_SPOTS,
  RECIPES,
  ROOMS,
  type DayLook,
  type PieceName,
  type RecipeItem,
  type RecipeName,
} from "./officeKit";
import { CLUSTERS, CLUSTER_CENTERS, TILE_H, TILE_W } from "./seatLayout";

/**
 * Makes the room feel larger: everything standing in it is drawn this much
 * smaller while keeping its place, so the gaps between things grow.
 */
export const ROOMY = 0.85;

export interface Point {
  x: number;
  y: number;
}

type Facing = "front" | "back";
export type Aisle = "top" | "mid" | "bottom";

export interface PlacedPiece {
  piece: PieceName;
  /** Bottom centre. */
  x: number;
  y: number;
  /** The box the piece is fitted into. */
  width: number;
  height: number;
  layer: "floor" | "wall" | "room";
  flip: boolean;
}

export interface GatherSpot extends Point {
  face: Facing;
}

/** A place where agents meet: who stands where, and which aisle leads there. */
export interface GatherPlace {
  x: number;
  aisle: Aisle;
  /** Where to step off the aisle; null means straight below or above each spot. */
  via: number | null;
  spots: GatherSpot[];
}

export interface TileLayout {
  placed: PlacedPiece[];
  gather: GatherPlace[];
}

export function isTileFlipped(tile: number): boolean {
  return tile % 2 === 1;
}

/** A position inside a tile, in tile units, to office units. */
function placeX(tile: number, x: number): number {
  return tile * TILE_W + (isTileFlipped(tile) ? TILE_W - x : x);
}

// ---- Desks and seats ----

export interface SeatSpot extends Point {
  aisle: Aisle;
  /** Seats behind the desks face the viewer; seats in front of them show their back. */
  behindDesk: boolean;
  /** Which of the desk picture's two monitors a seat in front of the desk looks at. */
  screenIndex: 0 | 1;
}

export interface DeskSpot extends Point {
  tile: number;
  cluster: number;
  flipped: boolean;
  seats: SeatSpot[];
}

export function deskSpot(tile: number, cluster: number): DeskSpot {
  const flipped = isTileFlipped(tile);
  const [cx, cy] = CLUSTER_CENTERS[cluster]!;
  const mx = cx * TILE_W;
  const my = cy * TILE_H;
  // Clusters 0, 1, 4 and 5 are the upper row of desks; the rest are the lower row.
  const upper = cluster % 4 < 2;
  const seats = CLUSTERS[cluster]!.map(([fx, fy], seatIdx): SeatSpot => {
    const back = seatIdx < 2;
    const column = seatIdx % 2 === 0 ? 0 : 1;
    return {
      // The seats draw in toward their desk as it shrinks.
      x: placeX(tile, mx + (fx * TILE_W - mx) * ROOMY),
      y: my + (fy * TILE_H - my) * ROOMY,
      aisle: upper ? (back ? "top" : "mid") : back ? "mid" : "bottom",
      behindDesk: back,
      // The desk picture is mirrored with its tile, so this needs no flipping.
      screenIndex: column,
    };
  });
  return { tile, cluster, flipped, x: placeX(tile, mx), y: my, seats };
}

export function npcHomeSpot(tile: number, spot: number): Point {
  const [x, y] = NPC_HOME_SPOTS[spot % NPC_HOME_SPOTS.length]!;
  return { x: placeX(tile, x), y };
}

// ---- Furniture ----

function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SX = TILE_W / BASE_W;
const SY = TILE_H / BASE_H;

function extent(items: readonly RecipeItem[]): [number, number] {
  return [Math.min(...items.map((i) => i[1])), Math.max(...items.map((i) => i[3]))];
}

/**
 * Furnish one tile. The first is laid out with every room's `first` recipe.
 * Each later one draws a recipe per room at random (never the one the same room
 * has on the tile before, and no recipe twice among the back rooms or among the
 * bottom rooms), sometimes mirrored, with its own mix of plants. The numbers
 * come from the tile's index, so the office is the same every time.
 */
function furnish(
  tile: number,
  before: readonly RecipeName[],
): { placed: PlacedPiece[]; chosen: RecipeName[] } {
  const flipped = isTileFlipped(tile);
  const rng = seededRandom(tile * 7919 + 17);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng() * list.length)]!;
  const placed: PlacedPiece[] = [];
  const put = (piece: PieceName, x0: number, y0: number, x1: number, y1: number, option: string) =>
    placed.push({
      piece,
      x: tile * TILE_W + ((x0 + x1) / 2) * SX,
      y: y1 * SY,
      width: (x1 - x0) * SX * ROOMY,
      height: (y1 - y0) * SY * ROOMY,
      layer: option.includes("floor") ? "floor" : option.includes("wall") ? "wall" : "room",
      flip: option.includes("flip"),
    });

  const usedBack = new Set<RecipeName>();
  const usedBottom = new Set<RecipeName>();
  const chosen: RecipeName[] = [];
  ROOMS.forEach((room, r) => {
    const band =
      r < BACK_ROOM_COUNT ? usedBack : r < BOTTOM_ROOM_END ? usedBottom : new Set<RecipeName>();
    let name = room.first;
    if (tile > 0) {
      // Different from next door first; unused in this band if possible.
      const changed = room.options.filter((o) => o !== before[r]);
      const fresh = changed.filter((o) => !band.has(o));
      name = pick(fresh.length ? fresh : changed.length ? changed : room.options);
    }
    band.add(name);
    chosen.push(name);
    // The building is mirrored on every second tile, so the room is on the other side there.
    const centre = flipped ? BASE_W - room.centre : room.centre;
    let items: readonly RecipeItem[] = RECIPES[name];
    let [left, right] = extent(items);
    if (right - left > room.width - 10) {
      // A narrow room: leave the extras out.
      items = items.filter((i) => !(i[5] ?? "").includes("extra"));
      [left, right] = extent(items);
    }
    const squeeze = Math.min(1, (room.width - 10) / (right - left));
    const middle = (left + right) / 2;
    const mirrored = tile > 0 && !room.keepSide && rng() < 0.5;
    for (const [piece, x0, y0, x1, y1, option = ""] of items) {
      const a = (x0 - middle) * squeeze;
      const b = (x1 - middle) * squeeze;
      const top = y1 - (y1 - y0) * squeeze;
      const flip = option.includes("flip") !== mirrored;
      put(
        piece,
        centre + (mirrored ? -b : a),
        top,
        centre + (mirrored ? -a : b),
        y1,
        option.replace("flip", "") + (flip ? " flip" : ""),
      );
    }
  });

  PLANT_SPOTS.forEach(([x0, y0, x1, y1], i) => {
    // Now and then a spot is left empty.
    if (tile > 0 && rng() < 0.2) return;
    const shift = tile > 0 ? (rng() - 0.5) * 36 : 0;
    const a = (flipped ? BASE_W - x1 : x0) + shift;
    const b = (flipped ? BASE_W - x0 : x1) + shift;
    put(
      tile > 0 ? pick(PLANT_KINDS) : FIRST_PLANTS[i]!,
      a,
      y0,
      b,
      y1,
      rng() < 0.5 && tile > 0 ? "flip" : "",
    );
  });
  return { placed, chosen };
}

/** Desk x positions on a tile and its neighbours, to keep gatherings off the desks. */
function nearbyDeskXs(tile: number): number[] {
  const xs: number[] = [];
  for (let t = Math.max(0, tile - 1); t <= tile + 1; t++) {
    for (const [cx] of CLUSTER_CENTERS) xs.push(placeX(t, cx * TILE_W));
  }
  return xs;
}

/** Places to gather, worked out from the furniture. */
function gatherPlaces(tile: number, placed: readonly PlacedPiece[]): GatherPlace[] {
  const deskXs = nearbyDeskXs(tile);
  const places: GatherPlace[] = [];
  const add = (
    f: PlacedPiece,
    aisle: Aisle,
    via: number | null,
    spots: [number, number, Facing][],
  ) =>
    places.push({
      x: f.x,
      aisle,
      via,
      spots: spots.map(([dx, dy, face]) => ({ x: f.x + dx, y: f.y + dy, face })),
    });
  for (const f of placed) {
    const w = f.width;
    const h = f.height;
    if (f.piece === "kanban") {
      add(f, "top", f.x - w / 2 - 110, [
        [-130, 95, "back"],
        [20, 118, "back"],
        [150, 92, "back"],
        [w / 2 + 95, 12, "front"],
      ]);
    } else if (f.piece === "touchdown") {
      add(f, "bottom", null, [
        [-(w / 2 + 75), -50, "front"],
        [w / 2 + 75, -50, "front"],
        [0, 78, "back"],
      ]);
    } else if (f.piece === "workbench" || f.piece === "meetTable") {
      // The big tables have hardly any stools: some stand behind, facing the viewer, some in front.
      add(f, "top", f.x - w / 2 - 100, [
        [-w * 0.27, -h * 0.8, "front"],
        [w * 0.27, -h * 0.8, "front"],
        [-w * 0.18, 26, "back"],
        [0, -h * 0.8, "front"],
        [w * 0.2, 30, "back"],
      ]);
    } else if (f.piece === "makerBench") {
      add(f, "top", f.x - w / 2 - 95, [
        [-w * 0.22, -h * 0.7, "front"],
        [w * 0.2, -h * 0.7, "front"],
        [w * 0.24, 26, "back"],
      ]);
    } else if (f.piece === "espressoBar" && !deskXs.some((x) => Math.abs(x - f.x) < 620)) {
      add(f, "top", null, [
        [-185, 108, "back"],
        [5, 122, "back"],
        [190, 104, "back"],
      ]);
    }
  }
  return places;
}

// Each tile's recipes depend on the tile before it, so layouts are built in order and kept.
const layouts: TileLayout[] = [];
const chosenByTile: RecipeName[][] = [];

export function tileLayout(tile: number): TileLayout {
  for (let t = layouts.length; t <= tile; t++) {
    const { placed, chosen } = furnish(t, chosenByTile[t - 1] ?? ROOMS.map((room) => room.first));
    chosenByTile.push(chosen);
    layouts.push({ placed, gather: gatherPlaces(t, placed) });
  }
  return layouts[tile]!;
}

// ---- Walking. Agents travel along three aisles (the top of the hall, between the two rows
//      of desks, the bottom), joined by lanes between the blocks of desks. ----

export const AISLE_Y: Record<Aisle, number> = { top: 985, mid: 1550, bottom: 2150 };
const LANES = [40, 920, 1720, 2880, 3680, 4540];

export function laneXs(tiles: number): number[] {
  return Array.from({ length: tiles }, (_, tile) => LANES.map((x) => placeX(tile, x))).flat();
}

/**
 * The way from a seat to a gathering spot: out to the seat's own aisle, along it
 * to a lane, down the lane to the spot's aisle, along that, then off it to the spot.
 */
export function wayTo(
  seat: { x: number; aisle: Aisle },
  place: GatherPlace,
  spot: GatherSpot,
  lanes: readonly number[],
): Point[] {
  const via = place.via ?? spot.x;
  const way: Point[] = [{ x: seat.x, y: AISLE_Y[seat.aisle] }];
  if (seat.aisle !== place.aisle) {
    const cost = (x: number) => Math.abs(seat.x - x) + Math.abs(x - via);
    const lane = lanes.reduce((best, x) => (cost(x) < cost(best) ? x : best), lanes[0] ?? seat.x);
    way.push({ x: lane, y: AISLE_Y[seat.aisle] }, { x: lane, y: AISLE_Y[place.aisle] });
  }
  way.push({ x: via, y: AISLE_Y[place.aisle] });
  if (place.via !== null) way.push({ x: via, y: spot.y });
  way.push({ x: spot.x, y: spot.y });
  return way;
}

// ---- Light ----

export interface OfficeLight {
  from: DayLook;
  to: DayLook;
  /** How far the cross-fade from `from` to `to` has got, 0–1. */
  mix: number;
  tone: [number, number, number, number];
  glow: number;
  sun: number;
  /** Which way sunlight slants: 1 in the early morning, -1 in the late afternoon. */
  lean: number;
}

export function lightAt(hour: number): OfficeLight {
  let i = 1;
  while (i < DAY_PHASES.length - 1 && DAY_PHASES[i]!.at < hour) i++;
  const a = DAY_PHASES[i - 1]!;
  const b = DAY_PHASES[i]!;
  const k = Math.max(0, Math.min(1, (hour - a.at) / (b.at - a.at)));
  const blend = (x: number, y: number) => x + (y - x) * k;
  return {
    from: a.shell,
    to: b.shell,
    mix: a.shell === b.shell ? 0 : k,
    tone: [
      blend(a.tone[0], b.tone[0]),
      blend(a.tone[1], b.tone[1]),
      blend(a.tone[2], b.tone[2]),
      blend(a.tone[3], b.tone[3]),
    ],
    glow: blend(a.glow, b.glow),
    sun: blend(a.sun, b.sun),
    lean: Math.max(-1, Math.min(1, (12.5 - hour) / 5)),
  };
}
