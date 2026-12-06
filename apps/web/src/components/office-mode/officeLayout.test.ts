import { describe, expect, it } from "vitest";

import { ROOMS } from "./officeKit";
import { AISLE_Y, deskSpot, laneXs, lightAt, tileLayout, wayTo } from "./officeLayout";
import { TILE_W } from "./seatLayout";

describe("tileLayout", () => {
  it("furnishes the first tile with every room's first recipe", () => {
    const pieces = tileLayout(0).placed.map((piece) => piece.piece);
    expect(pieces).toContain("bookshelf");
    expect(pieces).toContain("espressoBar");
    expect(pieces).toContain("reception");
    expect(pieces).toContain("workbench");
    expect(ROOMS[0]!.first).toBe("library");
  });

  it("lays out the same office every time", () => {
    expect(tileLayout(3)).toBe(tileLayout(3));
    expect(tileLayout(2).placed.length).toBeGreaterThan(10);
  });

  it("keeps each tile's furniture inside that tile", () => {
    for (const tile of [0, 1, 2, 3]) {
      for (const piece of tileLayout(tile).placed) {
        expect(piece.x).toBeGreaterThan(tile * TILE_W);
        expect(piece.x).toBeLessThan((tile + 1) * TILE_W);
      }
    }
  });

  it("finds places to gather around the furniture", () => {
    const places = tileLayout(0).gather;
    expect(places.length).toBeGreaterThanOrEqual(3);
    for (const place of places) expect(place.spots.length).toBeGreaterThanOrEqual(3);
  });
});

describe("deskSpot", () => {
  it("mirrors every second tile", () => {
    const plain = deskSpot(0, 0);
    const mirrored = deskSpot(1, 0);
    expect(plain.flipped).toBe(false);
    expect(mirrored.flipped).toBe(true);
    expect(mirrored.x).toBeCloseTo(2 * TILE_W - plain.x);
    expect(mirrored.y).toBe(plain.y);
  });

  it("seats two behind the desks and two in front", () => {
    const { seats, y } = deskSpot(0, 2);
    expect(seats.map((seat) => seat.behindDesk)).toEqual([true, true, false, false]);
    expect(seats[0]!.y).toBeLessThan(y);
    expect(seats[2]!.y).toBeGreaterThan(y);
    expect(seats.map((seat) => seat.aisle)).toEqual(["mid", "mid", "bottom", "bottom"]);
  });
});

describe("wayTo", () => {
  it("leaves by the seat's aisle and ends on the spot", () => {
    const seat = deskSpot(0, 0).seats[2]!;
    const place = tileLayout(0).gather[0]!;
    const spot = place.spots[0]!;
    const way = wayTo(seat, place, spot, laneXs(1));
    expect(way[0]).toEqual({ x: seat.x, y: AISLE_Y[seat.aisle] });
    expect(way.at(-1)).toEqual({ x: spot.x, y: spot.y });
  });
});

describe("lightAt", () => {
  it("is plain daylight at noon", () => {
    const light = lightAt(12);
    expect(light.from).toBe("day");
    expect(light.mix).toBe(0);
    expect(light.sun).toBe(1);
    expect(light.glow).toBe(0);
  });

  it("cross-fades from day to sunset in the evening", () => {
    const light = lightAt(17.5);
    expect(light.from).toBe("day");
    expect(light.to).toBe("sunset");
    expect(light.mix).toBeCloseTo(0.5);
  });

  it("glows at night", () => {
    expect(lightAt(23).glow).toBe(1);
    expect(lightAt(2).from).toBe("night");
  });
});
