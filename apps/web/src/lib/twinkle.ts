/**
 * The maths of the working mark: a small grid of dots that twinkle, each on its
 * own phase and speed, with no sweep. Pure, so the same grid always twinkles the
 * same way for the same seed.
 */

export interface TwinkleDot {
  phase: number;
  speed: number;
  /** A few dots stay dim, so the cluster does not pulse as one. */
  damp: number;
}

/** A stable pseudo-random number in 0..<1 per dot and use. */
export function twinkleRandom(i: number, j: number, seed: number, k: number): number {
  const x = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7 + k * 19.3) * 43758.5453;
  return x - Math.floor(x);
}

/** What is fixed about each dot's twinkle, row by row: worked out once per grid. */
export function twinkleDots(columns: number, rows: number, seed: number): TwinkleDot[] {
  const dots: TwinkleDot[] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      dots.push({
        phase: twinkleRandom(i, j, seed, 1) * 6.283,
        speed: 0.9 + twinkleRandom(i, j, seed, 2) * 2.6,
        damp: twinkleRandom(i, j, seed, 3) < 0.12 ? 0.25 : 1,
      });
    }
  }
  return dots;
}

/** How lit a dot is at a time in seconds, 0…1: mostly dark, with a brief bright peak. */
export function twinkleAt(dot: TwinkleDot, t: number): number {
  const s = 0.5 + 0.5 * Math.sin(t * dot.speed + dot.phase);
  return s * s * s * s * s * dot.damp;
}

/** How many distinct seeds keys spread over, so neighbouring marks rarely share one. */
export const TWINKLE_SEED_COUNT = 1024;

/** A seed from a key, so two marks side by side do not blink in step. */
export function twinkleSeed(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
  return ((hash >>> 0) % TWINKLE_SEED_COUNT) + 1;
}
