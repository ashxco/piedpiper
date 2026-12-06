import { describe, expect, it } from "vitest";

import { resolveComposerPlaceholder } from "./composerPlaceholder";

const idle = { awaitingApproval: false, planFollowUp: false, threadStarted: false };

describe("resolveComposerPlaceholder", () => {
  it("asks anything on a new thread, and for follow-ups once it has started", () => {
    expect(resolveComposerPlaceholder(idle)).toBe("Ask anything");
    expect(resolveComposerPlaceholder({ ...idle, threadStarted: true })).toBe(
      "Ask for follow-up changes",
    );
  });

  it("names the redirect while an approval is pending, before a plan follow-up", () => {
    expect(
      resolveComposerPlaceholder({
        awaitingApproval: true,
        planFollowUp: true,
        threadStarted: true,
      }),
    ).toBe("Decline and redirect the agent");
  });

  it("offers to implement a proposed plan", () => {
    expect(resolveComposerPlaceholder({ ...idle, planFollowUp: true, threadStarted: true })).toBe(
      "Refine the plan, or leave blank to implement",
    );
  });

  it("keeps every placeholder short enough for one row on a phone", () => {
    for (const awaitingApproval of [false, true]) {
      for (const planFollowUp of [false, true]) {
        for (const threadStarted of [false, true]) {
          const text = resolveComposerPlaceholder({
            awaitingApproval,
            planFollowUp,
            threadStarted,
          });
          expect(text.length).toBeLessThanOrEqual(44);
        }
      }
    }
  });
});
