import { describe, expect, it } from "vitest";

import type { Project, SidebarThreadSummary } from "../../types";
import {
  assignOfficeSeats,
  castOfficeNpcs,
  characterStillUrl,
  seatMood,
  seededShuffle,
  viewportTileCount,
} from "./officeCast";

function project(id: string): Project {
  return { id, name: `Project ${id}` } as unknown as Project;
}

function thread(id: string, createdAt: string): SidebarThreadSummary {
  return { id, title: `Thread ${id}`, createdAt } as unknown as SidebarThreadSummary;
}

describe("assignOfficeSeats", () => {
  it("seats threads oldest first, four to a cluster, and keeps a desk for an empty project", () => {
    const seats = assignOfficeSeats(
      [
        {
          project: project("b"),
          threads: ["5", "1", "4", "2", "3"].map((n) => thread(`t${n}`, `2026-01-0${n}`)),
        },
        { project: project("a"), threads: [] },
      ],
      {},
    );
    // Project "a" sorts first and takes one cluster for its placeholder.
    expect(seats[0]).toMatchObject({ id: "empty-a", isPlaceholder: true, clusterInTile: 0 });
    expect(seats.slice(1).map((seat) => [seat.id, seat.clusterInTile, seat.seatIdx])).toEqual([
      ["t1", 1, 0],
      ["t2", 1, 1],
      ["t3", 1, 2],
      ["t4", 1, 3],
      ["t5", 2, 0],
    ]);
  });

  it("deals the same agents every time and numbers a repeated one", () => {
    const threads = Array.from({ length: 13 }, (_, n) =>
      thread(`t${String(n).padStart(2, "0")}`, `2026-01-${String(n + 1).padStart(2, "0")}`),
    );
    const input = [{ project: project("p"), threads }];
    const first = assignOfficeSeats(input, {});
    expect(assignOfficeSeats(input, {})).toEqual(first);
    const names = first.map((seat) => seat.agentName);
    // Twelve characters in a round, so the thirteenth is the first repeat.
    expect(new Set(names.slice(0, 12)).size).toBe(12);
    expect(names[12]).toMatch(/ II$/);
  });
});

describe("seatMood", () => {
  it("maps thread status to how the agent looks", () => {
    // A running agent's status does not pulse, but it is working.
    expect(seatMood({ statusLabel: "Working" })).toBe("working");
    expect(seatMood({ statusLabel: "Connecting" })).toBe("working");
    expect(seatMood({ statusLabel: null })).toBe("sleeping");
    expect(seatMood({ statusLabel: "Completed" })).toBe("resting");
    expect(seatMood({ statusLabel: "Failed" })).toBe("resting");
    expect(seatMood({ statusLabel: "Awaiting Input" })).toBe("active");
    expect(seatMood({ statusLabel: "Pending Approval" })).toBe("active");
  });
});

describe("castOfficeNpcs", () => {
  it("puts eight NPCs on each tile, at different spots, and honours a swap", () => {
    const npcs = castOfficeNpcs(2, { "npc-1-3": "character-someone" });
    expect(npcs).toHaveLength(16);
    expect(new Set(npcs.filter((npc) => npc.tile === 0).map((npc) => npc.spot)).size).toBe(8);
    expect(npcs.find((npc) => npc.id === "npc-1-3")?.characterFile).toBe("character-someone");
    expect(castOfficeNpcs(2, {})).toEqual(castOfficeNpcs(2, {}));
  });
});

describe("helpers", () => {
  it("shuffles the same way for the same seed without losing items", () => {
    const items = [1, 2, 3, 4, 5, 6];
    expect(seededShuffle(items, 7)).toEqual(seededShuffle(items, 7));
    expect(seededShuffle(items, 7).toSorted()).toEqual(items);
  });

  it("fills a wide window with enough tiles", () => {
    expect(viewportTileCount({ w: 0, h: 0 }, 1024)).toBe(1);
    expect(viewportTileCount({ w: 4000, h: 1000 }, 1024)).toBe(3);
  });

  it("points stills at the WebP pictures", () => {
    expect(characterStillUrl("npc", "character-x")).toBe("/characters/npcs/character-x.webp");
    expect(characterStillUrl("agent", "agent-qa-2d")).toBe(
      "/characters/resized-agents/agent-qa-2d.webp",
    );
  });
});
