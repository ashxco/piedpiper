import { describe, expect, it } from "vitest";

import { TWINKLE_SEED_COUNT, twinkleAt, twinkleDots, twinkleRandom, twinkleSeed } from "./twinkle";

describe("twinkle", () => {
  it("deals the same grid for the same seed, and a different one for another", () => {
    expect(twinkleDots(3, 3, 2)).toEqual(twinkleDots(3, 3, 2));
    expect(twinkleDots(3, 3, 2)).not.toEqual(twinkleDots(3, 3, 3));
    expect(twinkleDots(3, 3, 2)).toHaveLength(9);
  });

  it("keeps random numbers and brightness within 0 and 1", () => {
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const r = twinkleRandom(i, j, 4, 1);
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThan(1);
      }
    }
    for (const dot of twinkleDots(3, 3, 5)) {
      for (const t of [0, 0.7, 3, 12.5]) {
        const lit = twinkleAt(dot, t);
        expect(lit).toBeGreaterThanOrEqual(0);
        expect(lit).toBeLessThanOrEqual(1);
      }
    }
  });

  it("twinkles each dot on its own time", () => {
    const [a, b] = twinkleDots(3, 3, 1);
    const samples = [0, 1, 2, 3, 4].map((t) => [twinkleAt(a!, t), twinkleAt(b!, t)]);
    expect(samples.some(([x, y]) => Math.abs(x! - y!) > 0.05)).toBe(true);
  });

  it("gives every key a seed within range", () => {
    for (const key of ["", "thread-1", "billing", "a much longer key than the others"]) {
      const seed = twinkleSeed(key);
      expect(seed).toBeGreaterThanOrEqual(1);
      expect(seed).toBeLessThanOrEqual(TWINKLE_SEED_COUNT);
    }
    expect(twinkleSeed("atlas")).toBe(twinkleSeed("atlas"));
  });

  it("spreads keys over many seeds, so neighbouring marks rarely share one", () => {
    const seeds = new Set(Array.from({ length: 200 }, (_, i) => twinkleSeed(`thread-${i}`)));
    expect(seeds.size).toBeGreaterThan(150);
  });
});
