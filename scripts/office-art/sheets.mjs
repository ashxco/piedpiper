// Shared helpers for the office art scripts: find the figures on a generated sheet,
// sort them into rows, and judge whether a sheet is usable.
import sharp from "sharp";

export { sharp };

/** A picture's RGBA pixels. */
export async function raw(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { d: data, w: info.width, h: info.height };
}

/**
 * The separate figures on a transparent sheet, as boxes. Parts closer than `join`
 * coarse cells count as one figure, so a held object stays with its holder.
 */
export function findPieces(img, join = 2) {
  const S = 4;
  const w = Math.floor(img.w / S);
  const h = Math.floor(img.h / S);
  const solid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      solid[y * w + x] = img.d[((y * S + 2) * img.w + x * S + 2) * 4 + 3] > 40 ? 1 : 0;
    }
  }
  const near = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!solid[y * w + x]) continue;
      for (let b = -join; b <= join; b++) {
        for (let a = -join; a <= join; a++) {
          const X = x + a;
          const Y = y + b;
          if (X >= 0 && X < w && Y >= 0 && Y < h) near[Y * w + X] = 1;
        }
      }
    }
  }
  const seen = new Uint8Array(w * h);
  const found = [];
  for (let start = 0; start < w * h; start++) {
    if (!near[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let x0 = w;
    let x1 = 0;
    let y0 = h;
    let y1 = 0;
    let size = 0;
    while (stack.length) {
      const q = stack.pop();
      const x = q % w;
      const y = (q - x) / w;
      if (solid[q]) {
        size++;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      for (const n of [q - 1, q + 1, q - w, q + w]) {
        if (n >= 0 && n < w * h && near[n] && !seen[n] && Math.abs((n % w) - x) <= 1) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    if (size > 150)
      found.push({ x: x0 * S, y: y0 * S, w: (x1 - x0 + 1) * S, h: (y1 - y0 + 1) * S });
  }
  return found;
}

/** Figures sorted into rows of the given sizes: top to bottom, then left to right. */
export function intoRows(pieces, counts) {
  const sorted = pieces.toSorted((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
  const rows = [];
  let n = 0;
  for (const count of counts) {
    rows.push(sorted.slice(n, n + count).toSorted((a, b) => a.x - b.x));
    n += count;
  }
  return rows;
}

/**
 * Why a sheet cannot be used, or null when it can: it needs exactly the expected
 * figures, of similar height, none cut by the edge, on a transparent background.
 */
export function check(img, pieces, counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  if (pieces.length !== total) return `expected ${total} figures, found ${pieces.length}`;
  const heights = pieces.map((p) => p.h);
  const tallest = Math.max(...heights);
  const shortest = Math.min(...heights);
  if (shortest < tallest * 0.72) return `figure heights vary too much (${shortest}–${tallest})`;
  if (
    pieces.some((p) => p.x <= 0 || p.y <= 0 || p.x + p.w >= img.w - 4 || p.y + p.h >= img.h - 4)
  ) {
    return "a figure touches the edge";
  }
  let opaque = 0;
  for (let i = 3; i < img.d.length; i += 4 * 97) if (img.d[i] > 40) opaque++;
  if (opaque / (img.d.length / (4 * 97)) > 0.6) return "background is not transparent";
  return null;
}

/** The value after `--name` on the command line, or `fallback`. */
export function option(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}
