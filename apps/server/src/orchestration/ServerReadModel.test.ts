import { type OrchestrationThread, ProjectId, ThreadId } from "@piedpiper/contracts";
import { describe, expect, it } from "vitest";
import { replaceReadModelThread, type ServerReadModel } from "./ServerReadModel.ts";

function thread(i: number): OrchestrationThread {
  return {
    id: ThreadId.makeUnsafe(`thread-${i}`),
    projectId: ProjectId.makeUnsafe("project"),
    title: "original",
    modelSelection: { provider: "claudeAgent", model: "claude-opus-5-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    session: null,
    createdAt: "2026-02-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    messages: [],
    activities: [],
    checkpoints: [],
    proposedPlans: [],
  };
}

describe("replaceReadModelThread", () => {
  it("preserves snapshots and iteration order across interleaved updates and compaction", () => {
    const rows = Array.from({ length: 80 }, (_, i) => thread(i));
    const initial = new Map(rows.map((row) => [row.id, row]));
    let current: ServerReadModel["threads"] = initial;
    const expected = new Map(initial);
    for (let i = 0; i < 120; i++) {
      const row = rows[i % 3 ? i % rows.length : 0]!;
      const changed = { ...row, title: String(i) };
      const previous = current;
      current = replaceReadModelThread(previous, changed);
      expect(previous.get(row.id)).toBe(expected.get(row.id));
      expected.set(row.id, changed);
      expect(current.get(row.id)).toBe(changed);
      expect(current.has(row.id)).toBe(true);
      expect(current.size).toBe(expected.size);
      expect(Array.from(current.values())).toEqual(Array.from(expected.values()));
    }
    expect(Array.from(initial.values())).toEqual(rows);
    expect(Array.from(current)).toEqual(Array.from(expected));
    expect(Array.from(current.keys())).toEqual(Array.from(initial.keys()));
    const visited: OrchestrationThread[] = [];
    current.forEach((row, id, source) => {
      expect(source).toBe(current);
      expect(id).toBe(row.id);
      visited.push(row);
    });
    expect(visited).toEqual(Array.from(expected.values()));
    const added = thread(82);
    expect(Array.from(replaceReadModelThread(current, added))).toEqual(
      Array.from(expected.set(added.id, added)),
    );
    expect(current.has(added.id)).toBe(false);
  });
});
