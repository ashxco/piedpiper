#!/usr/bin/env node
// Bakes the painted office art into the compact WebP files in apps/web/public/office.
//
//   node scripts/office-art/bake-building.mjs <source-art dir> <apps/web/public/office>
//
// The source art is generated, not kept in the repository. <source-art dir> holds:
//   kit/shell_sf.png, kit/shell_sf_{dawn,sunset,night}.png   the empty building, per time of day
//   sky/key.png                  the building with everything outside the glass flat magenta
//   sky/pano_{day,dawn,sunset,night}_{1..5}.png               the bay panorama, in five sections
//   kit/sheet{A,B,C,D,F,G,I,J,L}.png                          furniture sprite sheets
//   furniture2.png                                            the desk cluster and chairs
// It prints the rectangle of every furniture piece, which officeKit.ts lists.
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const [SRC, OUT] = process.argv.slice(2);
if (!SRC || !OUT) {
  console.error("usage: bake-building.mjs <source-art dir> <out dir>");
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const raw = async (file) => {
  const { data, info } = await sharp(path.join(SRC, file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { d: data, w: info.width, h: info.height };
};
const LOOKS = ["day", "dawn", "sunset", "night"];

// ---- Shells: cut the glass out (magenta in the key picture) and paint over the small high window.
const WALL_PATCH = [1522, 704, 1660, 766, 1310];
async function bakeShells() {
  const key = await raw("sky/key.png");
  for (const look of LOOKS) {
    const s = await raw(`kit/shell_sf${look === "day" ? "" : "_" + look}.png`);
    if (s.w !== key.w || s.h !== key.h) throw new Error("key size mismatch");
    const band = Math.round(s.h * 0.235);
    for (let i = 0; i < s.w * band; i++) {
      const r = key.d[i * 4],
        g = key.d[i * 4 + 1],
        b = key.d[i * 4 + 2];
      const open = Math.max(0, Math.min(1, (Math.min(r, b) - g - 50) / 110));
      s.d[i * 4 + 3] = Math.round(s.d[i * 4 + 3] * (1 - open));
    }
    const [x0, y0, x1, y1, from] = WALL_PATCH,
      edge = 8,
      shift = from - x0,
      src = Buffer.from(s.d);
    const ramp = (v) => Math.max(0, Math.min(1, v / edge));
    for (let y = y0 - edge; y < y1 + edge; y++)
      for (let x = x0 - edge; x < x1 + edge; x++) {
        const m = Math.min(
          ramp(x - (x0 - edge)),
          ramp(x1 + edge - x),
          ramp(y - (y0 - edge)),
          ramp(y1 + edge - y),
        );
        const k = m * m * (3 - 2 * m),
          to = (y * s.w + x) * 4,
          at = (y * s.w + x + shift) * 4;
        for (let c = 0; c < 4; c++)
          s.d[to + c] = Math.round(s.d[to + c] * (1 - k) + src[at + c] * k);
      }
    await sharp(s.d, { raw: { width: s.w, height: s.h, channels: 4 } })
      .webp({ quality: 88, alphaQuality: 100 })
      .toFile(path.join(OUT, `shell-${look}.webp`));
  }
}

// ---- Skyline: five panorama sections per look, cropped around the waterline and cross-faded.
const SHORES = [0.636, 0.6, 0.613, 0.57, 0.61],
  BAND = 0.215,
  SHORE_AT = 0.8,
  OVERLAP = 0.09;
async function bakeSkylines() {
  for (const look of LOOKS) {
    const parts = await Promise.all(SHORES.map((_, n) => raw(`sky/pano_${look}_${n + 1}.png`)));
    const w0 = parts[0].w,
      h0 = Math.round(w0 * BAND),
      lap = Math.round(w0 * OVERLAP),
      step = w0 - lap;
    const W = step * parts.length + lap,
      out = Buffer.alloc(W * h0 * 3);
    parts.forEach((p, n) => {
      if (p.w !== w0) throw new Error("pano width mismatch");
      const top = Math.round(p.h * SHORES[n] - h0 * SHORE_AT);
      for (let y = 0; y < h0; y++)
        for (let x = 0; x < w0; x++) {
          const k = n > 0 && x < lap ? x / lap : 1,
            from = ((top + y) * p.w + x) * 4,
            to = (y * W + n * step + x) * 3;
          for (let c = 0; c < 3; c++)
            out[to + c] = Math.round(out[to + c] * (1 - k) + p.d[from + c] * k);
        }
    });
    await sharp(out, { raw: { width: W, height: h0, channels: 3 } })
      .webp({ quality: 84 })
      .toFile(path.join(OUT, `sky-${look}.webp`));
    console.error(`sky-${look}: ${W}x${h0}`);
  }
}

// ---- Furniture sheets: find each separate piece and read them off row by row.
const SHEETS = {
  A: {
    columns: 4,
    rows: 3,
    pieces: [
      "bookshelf",
      null,
      "rug",
      "lamp",
      "sideTable",
      "plantSmall",
      "plantTall",
      "meetingOval",
      "screen",
      "wallShelves",
      "espressoBar",
      "barStool",
    ],
  },
  B: {
    columns: 4,
    rows: 3,
    pieces: [
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      "plantBushy",
      "wallBoard",
      "mobileBoard",
    ],
  },
  C: {
    columns: 5,
    rows: 3,
    pieces: [
      null,
      null,
      null,
      "meetingLong",
      null,
      null,
      null,
      null,
      null,
      null,
      "planterBox",
      "standTable",
      "cart",
      "plantSlender",
      "floorPlant",
    ],
  },
  F: {
    columns: 4,
    rows: 2,
    pieces: [
      "sofa",
      "sofaTan",
      "accentChair",
      "coffeeTable",
      "pouffeRed",
      "pouffeBlue",
      "loungeRug",
      "arcLamp",
    ],
  },
  G: {
    columns: 4,
    rows: 2,
    join: 1,
    pieces: [
      "kitchenette",
      "wallShelf",
      "fridge",
      "cafeTable",
      null,
      "printStation",
      "lockers",
      "snackPoint",
    ],
  },
  L: { columns: 3, rows: 1, pieces: ["workbench", "meetTable", "makerBench"] },
  J: {
    columns: 4,
    rows: 2,
    join: 1,
    pieces: ["touchdown", "booth", "kanban", null, "bleacher", null, "planterDivider", null],
  },
  I: { columns: 1, rows: 1, join: 4, pieces: ["reception"] },
  D: {
    columns: 4,
    rows: 2,
    pieces: [
      null,
      null,
      "bigBoard",
      "pinWall",
      null,
      "beanbagYellow",
      "beanbagTeal",
      "supplyShelf",
    ],
  },
};
/** Vertical centre of a found piece rectangle `[x, y, w, h]`. */
const level = (p) => p[1] + p[3] / 2;

function findPieces(img, columns, rows, join = 2) {
  const counts = Array(rows).fill(columns),
    total = columns * rows;
  const S = 4,
    w = Math.floor(img.w / S),
    h = Math.floor(img.h / S),
    solid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      solid[y * w + x] = img.d[((y * S + 2) * img.w + x * S + 2) * 4 + 3] > 40 ? 1 : 0;
  const near = new Uint8Array(w * h),
    R = join;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (solid[y * w + x])
        for (let b = -R; b <= R; b++)
          for (let a = -R; a <= R; a++) {
            const X = x + a,
              Y = y + b;
            if (X >= 0 && X < w && Y >= 0 && Y < h) near[Y * w + X] = 1;
          }
  const seen = new Uint8Array(w * h),
    found = [];
  for (let start = 0; start < w * h; start++) {
    if (!near[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let x0 = w,
      x1 = 0,
      y0 = h,
      y1 = 0,
      size = 0;
    while (stack.length) {
      const q = stack.pop(),
        x = q % w,
        y = (q - x) / w;
      if (solid[q]) {
        size++;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      for (const n of [q - 1, q + 1, q - w, q + w])
        if (n >= 0 && n < w * h && near[n] && !seen[n] && Math.abs((n % w) - x) <= 1) {
          seen[n] = 1;
          stack.push(n);
        }
    }
    if (size > 40) found.push([x0 * S, y0 * S, (x1 - x0 + 1) * S, (y1 - y0 + 1) * S]);
  }
  const byLevel = found.toSorted((a, b) => level(a) - level(b));
  const ordered = [];
  let n = 0;
  for (const count of counts) {
    ordered.push(...byLevel.slice(n, n + count).toSorted((a, b) => a[0] - b[0]));
    n += count;
  }
  return { ordered, complete: found.length === total, found: found.length, total };
}
async function bakeSheets() {
  const pieces = {};
  for (const [name, sheet] of Object.entries(SHEETS)) {
    const img = await raw(`kit/sheet${name}.png`);
    const { ordered, complete, found, total } = findPieces(
      img,
      sheet.columns,
      sheet.rows,
      sheet.join,
    );
    if (!complete) console.error(`sheet${name}: expected ${total} pieces, found ${found}`);
    sheet.pieces.forEach((piece, i) => {
      if (piece && ordered[i]) pieces[piece] = { sheet: name, rect: ordered[i] };
      else if (piece) console.error(`MISSING ${piece}`);
    });
    await sharp(img.d, { raw: { width: img.w, height: img.h, channels: 4 } })
      .webp({ quality: 88, alphaQuality: 100 })
      .toFile(path.join(OUT, `kit-${name.toLowerCase()}.webp`));
  }
  await sharp(path.join(SRC, "furniture2.png"))
    .webp({ quality: 90, alphaQuality: 100 })
    .toFile(path.join(OUT, "desk-kit.webp"));
  console.log(JSON.stringify(pieces));
}

await bakeShells();
await bakeSkylines();
await bakeSheets();
