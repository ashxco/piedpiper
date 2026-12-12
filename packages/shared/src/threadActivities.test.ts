import { EventId, type OrchestrationThreadActivity } from "@piedpiper/contracts";
import { expect, it } from "vitest";
import { appendThreadActivity, capThreadActivities } from "./threadActivities";

function row(i: number, kind: string): OrchestrationThreadActivity {
  return {
    id: EventId.makeUnsafe("row-" + i),
    sequence: i,
    kind,
    summary: "Event",
    tone: "info",
    createdAt: "2026-01-01T00:00:00.000Z",
    turnId: null,
    payload: {},
  };
}

it("matches a full sort and retention pass across windows, replays and snapshot forks", () => {
  let rows: OrchestrationThreadActivity[] = [];
  const kinds = [
    "tool.completed",
    "reasoning.block",
    "turn.model-switched",
    "goal.updated",
    "tool.started",
  ];
  const append = (next: OrchestrationThreadActivity) => {
    const before = rows.slice();
    const expected = capThreadActivities(
      [...before.filter((x) => x.id !== next.id), next].toSorted(
        (a, b) => a.sequence! - b.sequence!,
      ),
    );
    const after = appendThreadActivity(rows, next);
    expect(rows.every((item, i) => item === before[i]) && rows.length === before.length).toBe(true);
    expect(after.length).toBe(expected.length);
    expect(after.every((item, i) => item === expected[i])).toBe(true);
    rows = after;
  };
  for (let i = 0; i < 1500; i++) append(row(i, kinds[i % kinds.length]!));
  const snapshot = rows;
  append({ ...rows.at(-1)!, summary: "Latest" });
  append({ ...row(795, "tool.completed"), sequence: 1501 });
  append(row(2, "reasoning.block"));
  rows = snapshot;
  append(row(1502, "task.started"));
  append(row(1503, "user-input.requested"));
  append(row(1504, "task.completed"));
  append(row(1505, "user-input.resolved"));
});
