/**
 * Static data for the office building and its furniture kit.
 *
 * The building is an empty painted shell (one picture per time of day, with the
 * window glass cut out so the skyline shows through). Everything standing in it
 * is its own sprite, cut from the kit sheets in `public/office/`.
 */

/** A region of a picture: [x, y, width, height]. */
export type Rect = readonly [number, number, number, number];

export type DayLook = "dawn" | "day" | "sunset" | "night";

export const SHELL_URLS: Record<DayLook, string> = {
  dawn: "/office/shell-dawn.webp",
  day: "/office/shell-day.webp",
  sunset: "/office/shell-sunset.webp",
  night: "/office/shell-night.webp",
};

export const SKY_URLS: Record<DayLook, string> = {
  dawn: "/office/sky-dawn.webp",
  day: "/office/sky-day.webp",
  sunset: "/office/sky-sunset.webp",
  night: "/office/sky-night.webp",
};

const SHEET_URLS = {
  A: "/office/kit-a.webp",
  B: "/office/kit-b.webp",
  C: "/office/kit-c.webp",
  D: "/office/kit-d.webp",
  F: "/office/kit-f.webp",
  G: "/office/kit-g.webp",
  I: "/office/kit-i.webp",
  J: "/office/kit-j.webp",
  L: "/office/kit-l.webp",
} as const;

type SheetName = keyof typeof SHEET_URLS;

export const KIT_SHEET_URLS: readonly string[] = Object.values(SHEET_URLS);

/** Where each furniture piece sits on its sheet. */
const PIECE_RECTS = {
  bookshelf: ["A", [28, 36, 332, 272]],
  rug: ["A", [788, 124, 340, 144]],
  lamp: ["A", [1284, 36, 140, 280]],
  sideTable: ["A", [100, 412, 184, 212]],
  plantSmall: ["A", [492, 412, 168, 208]],
  plantTall: ["A", [868, 356, 172, 300]],
  meetingOval: ["A", [1160, 408, 364, 204]],
  espressoBar: ["A", [784, 716, 356, 272]],
  barStool: ["A", [1264, 740, 156, 228]],
  plantBushy: ["B", [476, 720, 196, 252]],
  mobileBoard: ["B", [1248, 704, 188, 296]],
  meetingLong: ["C", [824, 108, 348, 204]],
  planterBox: ["C", [24, 756, 284, 188]],
  standTable: ["C", [348, 736, 252, 220]],
  cart: ["C", [676, 760, 184, 192]],
  plantSlender: ["C", [992, 716, 140, 240]],
  floorPlant: ["C", [1248, 728, 228, 236]],
  sofa: ["F", [24, 168, 348, 204]],
  sofaTan: ["F", [408, 164, 344, 216]],
  accentChair: ["F", [832, 128, 244, 276]],
  coffeeTable: ["F", [1164, 140, 332, 236]],
  pouffeRed: ["F", [84, 668, 248, 220]],
  pouffeBlue: ["F", [428, 668, 248, 220]],
  loungeRug: ["F", [772, 688, 332, 168]],
  arcLamp: ["F", [1200, 552, 272, 372]],
  kitchenette: ["G", [12, 176, 376, 240]],
  wallShelf: ["G", [412, 140, 340, 248]],
  fridge: ["G", [840, 64, 256, 380]],
  cafeTable: ["G", [1172, 132, 340, 292]],
  printStation: ["G", [404, 656, 356, 256]],
  lockers: ["G", [768, 608, 364, 336]],
  snackPoint: ["G", [1240, 560, 204, 392]],
  workbench: ["L", [20, 368, 472, 372]],
  meetTable: ["L", [540, 360, 476, 344]],
  makerBench: ["L", [1040, 300, 464, 452]],
  touchdown: ["J", [28, 144, 344, 332]],
  booth: ["J", [396, 120, 392, 344]],
  kanban: ["J", [828, 116, 348, 360]],
  bleacher: ["J", [16, 624, 380, 304]],
  planterDivider: ["J", [788, 588, 392, 340]],
  reception: ["I", [128, 156, 1340, 732]],
  bigBoard: ["D", [780, 140, 356, 308]],
  pinWall: ["D", [1176, 128, 328, 320]],
  beanbagYellow: ["D", [436, 640, 276, 248]],
  beanbagTeal: ["D", [820, 640, 276, 248]],
  supplyShelf: ["D", [1180, 596, 324, 316]],
} as const satisfies Record<string, readonly [SheetName, Rect]>;

export type PieceName = keyof typeof PIECE_RECTS;

export function pieceArt(piece: PieceName): { url: string; rect: Rect } {
  const [sheet, rect] = PIECE_RECTS[piece];
  return { url: SHEET_URLS[sheet], rect };
}

/** The desk cluster and the two chair views share one sheet. */
export const DESK_SHEET_URL = "/office/desk-kit.webp";
export const DESK_RECT: Rect = [52, 200, 1036, 684];
export const CHAIR_FRONT_RECT: Rect = [1152, 16, 292, 472];
export const CHAIR_BACK_RECT: Rect = [1136, 524, 320, 460];
/** The two monitors that face the viewer, as fractions of the desk picture. */
export const DESK_SCREENS: readonly [Rect, Rect] = [
  [0.137, 0.213, 0.246, 0.212],
  [0.63, 0.213, 0.231, 0.212],
];

/** Recipes, rooms and plant spots are measured on the base picture of one tile. */
export const BASE_W = 1680;
export const BASE_H = 936;

/**
 * A furniture entry: the piece, then the box it is fitted into (left, top, right,
 * bottom). The piece stands on the box's bottom edge. Options: "floor" (lies on
 * the floor under everything), "wall" (hangs on a wall behind everything), "flip"
 * (mirrored), "extra" (left out when the room is narrow).
 */
export type RecipeItem = readonly [PieceName, number, number, number, number, string?];

/** Ways to furnish a room. A recipe can go in any room wide enough, and be mirrored. */
export const RECIPES = {
  // Areas along the back. The back wall is all glass, so nothing here hangs on a wall.
  library: [
    ["rug", 84, 242, 232, 288, "floor"],
    ["bookshelf", 8, 88, 250, 240],
    ["plantSmall", 5, 185, 58, 270],
    ["lamp", 196, 138, 244, 243],
    ["accentChair", 124, 204, 190, 278],
    ["sideTable", 192, 236, 236, 282],
  ],
  meeting: [
    ["plantTall", 268, 115, 330, 232, "extra"],
    ["meetingOval", 375, 172, 566, 268],
  ],
  espresso: [
    ["plantTall", 690, 150, 746, 262, "extra"],
    ["espressoBar", 752, 152, 977, 286],
    ["barStool", 768, 240, 808, 302],
    ["barStool", 826, 240, 866, 302],
    ["barStool", 886, 240, 926, 302],
  ],
  lounge: [
    ["loungeRug", 1128, 200, 1298, 286, "floor"],
    ["plantTall", 990, 128, 1050, 232],
    ["sofa", 1040, 170, 1175, 253],
    ["sofaTan", 1255, 176, 1385, 252, "flip"],
    ["coffeeTable", 1170, 212, 1256, 264],
    ["pouffeRed", 1108, 236, 1168, 288],
    ["pouffeBlue", 1262, 238, 1322, 290],
    ["arcLamp", 1368, 146, 1432, 234, "extra"],
  ],
  brainstorm: [
    ["mobileBoard", 1424, 112, 1493, 239, "flip"],
    ["plantSlender", 1500, 112, 1545, 199, "extra"],
    ["standTable", 1480, 184, 1581, 270],
    ["cart", 1560, 204, 1620, 262],
    ["mobileBoard", 1607, 115, 1676, 242],
  ],
  snug: [
    ["plantBushy", 1000, 150, 1066, 252],
    ["arcLamp", 1236, 134, 1300, 222, "extra flip"],
    ["sofaTan", 1062, 176, 1192, 252],
    ["accentChair", 1198, 182, 1266, 258],
    ["pouffeBlue", 1128, 240, 1188, 291],
  ],
  // Rooms along the bottom.
  lockers: [["lockers", 161, 720, 311, 858]],
  print: [["printStation", 433, 750, 583, 858]],
  boardroom: [["meetingLong", 618, 780, 873, 916]],
  reception: [["reception", 990, 761, 1205, 878]],
  pantry: [
    ["wallShelf", 1278, 700, 1378, 775, "wall"],
    ["kitchenette", 1272, 773, 1408, 858],
    ["fridge", 1410, 736, 1492, 858],
    ["cafeTable", 1306, 824, 1410, 913],
  ],
  snacks: [
    ["snackPoint", 1290, 741, 1352, 858],
    ["cafeTable", 1362, 792, 1466, 881],
    ["plantTall", 1440, 752, 1496, 858, "extra"],
  ],
  planter: [["planterBox", 1503, 768, 1643, 873]],
  nook: [
    ["plantTall", 150, 752, 206, 858],
    ["sofa", 196, 775, 331, 858],
    ["pouffeRed", 300, 822, 360, 874, "extra"],
  ],
  // The middle of the hall. Kept sparse on purpose: a couple of pieces with open floor around them.
  touchdown: [
    ["kanban", 644, 312, 758, 428],
    ["touchdown", 621, 468, 781, 621],
  ],
  booth: [
    ["booth", 613, 325, 789, 480],
    ["planterDivider", 629, 540, 773, 652, "extra"],
  ],
  meet: [["meetTable", 558, 398, 843, 602]],
  townhall: [
    ["kanban", 644, 306, 758, 422],
    ["bleacher", 611, 470, 791, 616],
  ],
  // The right-hand end of the hall: an open area for working things out, around one big bench.
  workshop: [
    ["bigBoard", 1436, 296, 1586, 421],
    ["beanbagYellow", 1606, 356, 1666, 416],
    ["workbench", 1424, 424, 1674, 622],
  ],
  makers: [
    ["pinWall", 1432, 298, 1557, 421],
    ["supplyShelf", 1576, 320, 1670, 412],
    ["makerBench", 1444, 414, 1654, 617],
    ["beanbagTeal", 1612, 600, 1672, 660, "extra"],
  ],
} as const satisfies Record<string, readonly RecipeItem[]>;

export type RecipeName = keyof typeof RECIPES;

/**
 * The places a recipe can go. `first` is what the first tile has there; later
 * tiles draw from `options`. Rooms 0–4 run along the back wall, 5–10 along the
 * bottom, and the last two stand in the hall.
 */
export interface OfficeRoom {
  centre: number;
  width: number;
  first: RecipeName;
  options: readonly RecipeName[];
  /** Never mirrored, because the room is not symmetrical. */
  keepSide?: boolean;
}

export const BACK_ROOM_COUNT = 5;
export const BOTTOM_ROOM_END = 11;

export const ROOMS: readonly OfficeRoom[] = [
  {
    centre: 125,
    width: 238,
    first: "library",
    options: ["library", "brainstorm", "snug", "meeting"],
  },
  {
    centre: 448,
    width: 385,
    first: "meeting",
    options: ["meeting", "lounge", "brainstorm", "library", "snug"],
  },
  {
    centre: 812,
    width: 318,
    first: "espresso",
    options: ["espresso", "espresso", "snug", "brainstorm"],
  },
  {
    centre: 1208,
    width: 450,
    first: "lounge",
    options: ["lounge", "meeting", "brainstorm", "library"],
  },
  {
    centre: 1562,
    width: 232,
    first: "brainstorm",
    options: ["brainstorm", "library", "snug", "meeting"],
  },
  { centre: 236, width: 205, first: "lockers", options: ["lockers", "print", "nook", "snacks"] },
  { centre: 508, width: 195, first: "print", options: ["print", "lockers", "snacks", "nook"] },
  { centre: 737, width: 262, first: "boardroom", options: ["boardroom", "boardroom", "pantry"] },
  { centre: 1098, width: 240, first: "reception", options: ["reception"] },
  { centre: 1380, width: 232, first: "pantry", options: ["pantry", "pantry", "snacks", "nook"] },
  { centre: 1576, width: 180, first: "planter", options: ["planter", "lockers", "print"] },
  {
    centre: 701,
    width: 330,
    first: "touchdown",
    options: ["touchdown", "booth", "meet", "townhall"],
    keepSide: true,
  },
  { centre: 1549, width: 258, first: "workshop", options: ["workshop", "makers"] },
];

/** Loose plants along the bottom edge, in front of walls: [left, top, right, bottom]. */
export const PLANT_SPOTS: readonly Rect[] = [
  [270, 866, 326, 936],
  [560, 866, 616, 936],
  [1150, 866, 1206, 936],
  [1480, 866, 1536, 936],
];
export const PLANT_KINDS: readonly PieceName[] = [
  "plantTall",
  "plantSmall",
  "plantBushy",
  "floorPlant",
  "plantSlender",
];
export const FIRST_PLANTS: readonly PieceName[] = [
  "floorPlant",
  "plantTall",
  "floorPlant",
  "plantSmall",
];

/**
 * Time of day. The building has four paintings and the hours between are a
 * cross-fade. Furniture and characters are painted once, in daylight, so they
 * are toned to sit in each light: `tone` is [r, g, b, strength]. `glow` is how
 * much screens and lamps shine, `sun` how strong the patches of sunlight are.
 */
export interface DayPhase {
  at: number;
  shell: DayLook;
  tone: readonly [number, number, number, number];
  glow: number;
  sun: number;
}

export const DAY_PHASES: readonly DayPhase[] = [
  { at: 0, shell: "night", tone: [44, 34, 72, 0.2], glow: 1, sun: 0 },
  { at: 5, shell: "night", tone: [44, 34, 72, 0.2], glow: 1, sun: 0 },
  { at: 6.5, shell: "dawn", tone: [150, 160, 205, 0.1], glow: 0.4, sun: 0 },
  { at: 8.5, shell: "day", tone: [255, 255, 255, 0], glow: 0, sun: 1 },
  { at: 16.5, shell: "day", tone: [255, 255, 255, 0], glow: 0, sun: 1 },
  { at: 18.5, shell: "sunset", tone: [255, 164, 96, 0.1], glow: 0.3, sun: 0 },
  { at: 21, shell: "night", tone: [44, 34, 72, 0.2], glow: 1, sun: 0 },
  { at: 24, shell: "night", tone: [44, 34, 72, 0.2], glow: 1, sun: 0 },
];

/**
 * Where NPCs stand, in tile units: open floor beside the lanes between the
 * blocks of desks and along the bottom aisle, clear of every furniture recipe
 * and a step off the lines agents walk along.
 */
export const NPC_HOME_SPOTS: readonly (readonly [number, number])[] = [
  [872, 1270],
  [968, 1860],
  [1655, 1250],
  [1660, 1900],
  [2940, 1250],
  [2935, 1900],
  [3632, 1270],
  [3728, 1860],
  [4595, 1560],
  [560, 2240],
  [1320, 2250],
  [1960, 2260],
  [3300, 2240],
  [4060, 2250],
  [4840, 2260],
];

/** What agents say to each other when they gather. */
export const HUDDLE_LINES: readonly string[] = [
  "What is blocking you?",
  "I can take that one.",
  "Demo on Friday?",
  "Let us split it in two.",
  "Good catch.",
  "Same page, then.",
  "I will pair with you on it.",
  "Ship it behind a flag.",
  "Two more minutes.",
  "Coffee first.",
];
