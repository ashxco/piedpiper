import { describe, expect, it } from "vitest";

import type { Project, SidebarThreadSummary } from "../../types";
import {
  agentCharacterFor,
  assignOfficeSeats,
  castOfficeNpcs,
  characterStillUrl,
  parseNpcSwaps,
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

function agentsIn(projectPrefix: string, seats: ReturnType<typeof assignOfficeSeats>) {
  return seats
    .filter((seat) => seat.id.startsWith(projectPrefix))
    .map((seat) => [seat.id, seat.agentCharacter, seat.agentName]);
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

  it("gives every agent the same character and a unique name every time", () => {
    const threads = Array.from({ length: 30 }, (_, n) =>
      thread(`t${String(n).padStart(2, "0")}`, `2026-01-${String(n + 1).padStart(2, "0")}`),
    );
    const input = [{ project: project("p"), threads }];
    const first = assignOfficeSeats(input, {});
    expect(assignOfficeSeats(input, {})).toEqual(first);
    // Thirty seats share twelve characters, so some repeat, numbered apart.
    const names = first.map((seat) => seat.agentName);
    expect(new Set(names).size).toBe(30);
    expect(names.some((name) => name.endsWith(" II"))).toBe(true);
    for (const seat of first) expect(seat.agentCharacter).toBe(agentCharacterFor(seat.id).file);
  });

  it("keeps another project's agents when a thread is created or archived", () => {
    const projectB = {
      project: project("b"),
      threads: ["b1", "b2", "b3", "b4", "b5"].map((id, n) => thread(id, `2026-02-0${n + 1}`)),
    };
    const before = assignOfficeSeats([{ project: project("a"), threads: [] }, projectB], {});
    const withNewThread = assignOfficeSeats(
      [
        {
          project: project("a"),
          threads: ["a1", "a2", "a3"].map((id) => thread(id, "2026-03-01")),
        },
        projectB,
      ],
      {},
    );
    expect(agentsIn("b", withNewThread)).toEqual(agentsIn("b", before));
    // The empty project's desk is kept by an agent picked from the project id.
    expect(before[0]).toMatchObject({ agentCharacter: agentCharacterFor("empty-a").file });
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

describe("parseNpcSwaps", () => {
  it("keeps only swaps to characters the office knows", () => {
    expect(parseNpcSwaps(null)).toEqual({});
    expect(parseNpcSwaps("null")).toEqual({});
    expect(parseNpcSwaps("42")).toEqual({});
    expect(parseNpcSwaps("[1,2]")).toEqual({});
    expect(parseNpcSwaps("{not json")).toEqual({});
    expect(
      parseNpcSwaps(
        JSON.stringify({
          "npc-0-1": "character-sv-gilfoyle",
          "npc-0-2": "character-nobody",
          "npc-0-3": 7,
        }),
      ),
    ).toEqual({ "npc-0-1": "character-sv-gilfoyle" });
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
