#!/usr/bin/env node
// Packs generated character pictures into the sprite sheets and stills the office uses.
//
//   node scripts/office-art/pack-characters.mjs <work-dir> <public/characters dir> [--only <id>]
//
// Reads <work-dir>/<id>/sheet.png (and, for people, stand.png and turn.png) as made by
// generate-characters.mjs, and writes:
//   sheets/<id>.webp           agents: 5×2 cells of 288×400: S, SE, E, NE, N, NW, W, SW, asleep
//                              people: 5×8 cells of 224×304: a row per direction in that same
//                              order, 4 walk frames then a standing pose
//   resized-agents/<id>-2d.webp, npcs/<id>.webp   the still from the front
// A person without stand.png stands in its feet-together walk frame; one without turn.png
// is packed with 5 rows, and the office mirrors the missing left-facing ones.
import fs from "node:fs";
import path from "node:path";

import { check, findPieces, intoRows, option, raw, sharp } from "./sheets.mjs";

const [workDir, charactersDir] = process.argv.slice(2);
if (!workDir || !charactersDir) {
  console.error("usage: pack-characters.mjs <work-dir> <public/characters dir> [--only <id>]");
  process.exit(2);
}
const only = option("only");

// `figure` is how tall the tallest figure is drawn in its cell; `pad` keeps feet off the edge.
const AGENT = { cols: 5, rows: 2, w: 288, h: 400, figure: 384, pad: 8 };
const PERSON = { cols: 5, w: 224, h: 304, figure: 288, pad: 8 };
const QUALITY = 78;

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

/** Scales a row to `height` by its median figure, but never draws its tallest past `figure`. */
const fitScale = (pieces, height, figure) =>
  Math.min(height / median(pieces.map((p) => p.h)), figure / Math.max(...pieces.map((p) => p.h)));

async function cut(file, piece, scale) {
  return sharp(file)
    .extract({ left: piece.x, top: piece.y, width: piece.w, height: piece.h })
    .resize({
      width: Math.max(1, Math.round(piece.w * scale)),
      height: Math.max(1, Math.round(piece.h * scale)),
      fit: "fill",
    })
    .png()
    .toBuffer();
}

/**
 * Lays one row of figures into grid row `r`. A walk row keeps its own motion: frames share
 * the row's baseline and centre line, so each frame's offset from its column is its sway.
 */
async function placeRow(layers, spec, file, row, r, scale, keepMotion, firstColumn = 0) {
  const base = Math.max(...row.map((p) => p.y + p.h));
  const centre = row.reduce((a, p) => a + p.x + p.w / 2, 0) / row.length;
  const pitch =
    row.length > 1
      ? (row.at(-1).x + row.at(-1).w / 2 - (row[0].x + row[0].w / 2)) / (row.length - 1)
      : 0;
  for (const [i, p] of row.entries()) {
    const c = firstColumn + i;
    const sway = keepMotion ? p.x + p.w / 2 - (centre + (i - (row.length - 1) / 2) * pitch) : 0;
    const lift = keepMotion ? base - (p.y + p.h) : 0;
    const w = Math.round(p.w * scale);
    const h = Math.round(p.h * scale);
    // A wide sway is pulled back in, so the frame stays inside its cell.
    const left = Math.min(
      Math.max(Math.round(c * spec.w + spec.w / 2 + sway * scale - w / 2), c * spec.w),
      (c + 1) * spec.w - w,
    );
    const top = Math.round((r + 1) * spec.h - spec.pad - lift * scale - h);
    if (w > spec.w || top < r * spec.h) {
      throw new Error(`a figure does not fit its cell (${w}×${h})`);
    }
    layers.push({ input: await cut(file, p, scale), left, top });
  }
}

/** The figures on a picture, in rows, or null when it is missing or unusable. */
async function rowsOf(file, counts) {
  if (!fs.existsSync(file)) return null;
  const img = await raw(file);
  const pieces = findPieces(img);
  return check(img, pieces, counts) ? null : intoRows(pieces, counts);
}

async function packAgent(dir) {
  const file = path.join(dir, "sheet.png");
  const rows = await rowsOf(file, [5, 4]);
  if (!rows) throw new Error("sheet.png is missing or unusable");
  const scale = AGENT.figure / Math.max(...rows.flat().map((p) => p.h));
  const layers = [];
  for (const [r, row] of rows.entries()) await placeRow(layers, AGENT, file, row, r, scale, false);
  return { spec: { ...AGENT }, layers, still: 0 };
}

async function packPerson(dir) {
  const walkFile = path.join(dir, "sheet.png");
  const walk = await rowsOf(walkFile, [4, 4, 4, 4, 4]);
  if (!walk) throw new Error("sheet.png is missing or unusable");
  const scale = PERSON.figure / Math.max(...walk.flat().map((p) => p.h));
  const walkHeight = median(walk.flat().map((p) => p.h)) * scale;
  const standFile = path.join(dir, "stand.png");
  const stand = await rowsOf(standFile, [5]);
  const turnFile = path.join(dir, "turn.png");
  const turn = await rowsOf(turnFile, [5, 5, 5]);
  const rowCount = turn ? 8 : 5;
  const spec = { ...PERSON, rows: rowCount };
  const layers = [];
  // S, SE, E, NE, N: walk frames, then the standing pose (or the feet-together frame).
  for (let r = 0; r < 5; r++) {
    await placeRow(layers, spec, walkFile, walk[r], r, scale, true);
    const standing = stand ? stand[0][r] : walk[r][1];
    const standScale = stand ? fitScale(stand[0], walkHeight, PERSON.figure) : scale;
    await placeRow(layers, spec, stand ? standFile : walkFile, [standing], r, standScale, false, 4);
  }
  // NW, W, SW come from turn.png, whose rows run SW, W, NW.
  if (turn) {
    const turnScale = fitScale(turn.flat(), walkHeight, PERSON.figure);
    for (const [i, r] of [7, 6, 5].entries()) {
      await placeRow(layers, spec, turnFile, turn[i].slice(0, 4), r, turnScale, true);
      await placeRow(layers, spec, turnFile, [turn[i][4]], r, turnScale, false, 4);
    }
  }
  return { spec, layers, still: 4 };
}

async function pack(id) {
  const dir = path.join(workDir, id);
  const agent = id.startsWith("agent-");
  const { spec, layers, still } = agent ? await packAgent(dir) : await packPerson(dir);
  const sheet = await sharp({
    create: {
      width: spec.cols * spec.w,
      height: spec.rows * spec.h,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(layers)
    .png()
    .toBuffer();
  const webp = { quality: QUALITY, alphaQuality: 100, effort: 6 };
  fs.mkdirSync(path.join(charactersDir, "sheets"), { recursive: true });
  await sharp(sheet)
    .webp(webp)
    .toFile(path.join(charactersDir, "sheets", `${id}.webp`));
  const stillPath = agent
    ? path.join(charactersDir, "resized-agents", `${id}-2d.webp`)
    : path.join(charactersDir, "npcs", `${id}.webp`);
  fs.mkdirSync(path.dirname(stillPath), { recursive: true });
  await sharp(sheet)
    .extract({ left: (still % spec.cols) * spec.w, top: 0, width: spec.w, height: spec.h })
    .webp({ ...webp, quality: 86 })
    .toFile(stillPath);
  return spec.rows;
}

const ids = fs
  .readdirSync(workDir)
  .filter(
    (entry) => fs.statSync(path.join(workDir, entry)).isDirectory() && (!only || entry === only),
  )
  .toSorted();
let packed = 0;
const problems = [];
const fiveRows = [];
for (const id of ids) {
  try {
    const rows = await pack(id);
    packed++;
    if (rows === 5) fiveRows.push(id);
  } catch (error) {
    problems.push(`${id}: ${error.message}`);
  }
}
console.log(`${packed} packed, ${problems.length} not`);
for (const problem of problems) console.log(`  ${problem}`);
if (fiveRows.length > 0) console.log(`packed without left-facing rows: ${fiveRows.join(", ")}`);
