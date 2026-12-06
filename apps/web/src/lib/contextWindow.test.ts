import { describe, expect, it } from "vitest";
import { EventId, type OrchestrationThreadActivity, TurnId } from "@piedpiper/contracts";

import { deriveLatestContextWindowSnapshot, formatContextWindowTokens } from "./contextWindow";

function makeActivity(id: string, kind: string, payload: unknown): OrchestrationThreadActivity {
  return {
    id: EventId.makeUnsafe(id),
    tone: "info",
    kind,
    summary: kind,
    payload,
    turnId: TurnId.makeUnsafe("turn-1"),
    createdAt: "2026-03-23T00:00:00.000Z",
  };
}

describe("contextWindow", () => {
  it("derives the latest valid context window snapshot", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 1000,
      }),
      makeActivity("activity-2", "tool.started", {}),
      makeActivity("activity-3", "context-window.updated", {
        usedTokens: 14_000,
        maxTokens: 258_000,
        compactsAutomatically: true,
        autoCompactThreshold: 117_000,
      }),
    ]);

    expect(snapshot).not.toBeNull();
    expect(snapshot?.usedTokens).toBe(14_000);
    expect(snapshot?.totalProcessedTokens).toBeNull();
    expect(snapshot?.maxTokens).toBe(258_000);
    expect(snapshot?.compactsAutomatically).toBe(true);
    expect(snapshot?.autoCompactThreshold).toBe(117_000);
  });

  it("keeps a zero-usage snapshot so the meter can show empty after compaction", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", { usedTokens: 50_000 }),
      makeActivity("activity-2", "context-window.updated", {
        usedTokens: 0,
        maxTokens: 200_000,
      }),
    ]);

    expect(snapshot?.usedTokens).toBe(0);
    expect(snapshot?.usedPercentage).toBe(0);
    expect(snapshot?.remainingTokens).toBe(200_000);
  });

  it("ignores malformed payloads", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {}),
    ]);

    expect(snapshot).toBeNull();
  });

  it("formats compact token counts", () => {
    expect(formatContextWindowTokens(999, "en-US")).toBe("999");
    expect(formatContextWindowTokens(1400, "en-US")).toBe("1.4k");
    expect(formatContextWindowTokens(14_000, "en-US")).toBe("14k");
    expect(formatContextWindowTokens(258_000, "en-US")).toBe("258k");
  });

  it("uses the locale's decimal separator", () => {
    expect(formatContextWindowTokens(1400, "de-DE")).toBe("1,4k");
    expect(formatContextWindowTokens(1_100_000, "de-DE")).toBe("1,1m");
    expect(formatContextWindowTokens(14_000, "de-DE")).toBe("14k");
  });

  it.each([
    [999_499, "999k"],
    [999_500, "1m"],
    [999_999, "1m"],
    [1_000_000, "1m"],
    [1_100_000, "1.1m"],
  ])("formats %d tokens as %s at the million boundary", (tokens, expected) => {
    expect(formatContextWindowTokens(tokens, "en-US")).toBe(expected);
  });

  it("rounds exact half-step token counts up in both units", () => {
    expect(
      [1_149, 1_150, 1_151, 9_950, 999_499, 999_500, 9_950_000].map((tokens) =>
        formatContextWindowTokens(tokens, "en-US"),
      ),
    ).toEqual(["1.1k", "1.2k", "1.2k", "10k", "999k", "1m", "10m"]);
  });

  it("includes total processed tokens when available", () => {
    const snapshot = deriveLatestContextWindowSnapshot([
      makeActivity("activity-1", "context-window.updated", {
        usedTokens: 81_659,
        totalProcessedTokens: 748_126,
        maxTokens: 258_400,
        lastUsedTokens: 81_659,
      }),
    ]);

    expect(snapshot?.usedTokens).toBe(81_659);
    expect(snapshot?.totalProcessedTokens).toBe(748_126);
  });
});
