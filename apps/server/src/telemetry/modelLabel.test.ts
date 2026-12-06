import { describe, expect, it } from "vitest";

import { analyticsModelLabel } from "./modelLabel.ts";

describe("analyticsModelLabel", () => {
  it("reports built-in models and their aliases by slug", () => {
    expect(analyticsModelLabel("claudeAgent", "claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(analyticsModelLabel("claudeAgent", "opus")).toBe("claude-opus-5-5");
    expect(analyticsModelLabel("claudeAgent", "claude-sonnet-4-6")).toBe("claude-sonnet-4-6");
    expect(analyticsModelLabel("codex", "5.4")).toBe("gpt-5.4");
  });

  it.each(["alice-private-finetune", "/Users/alice/models/local.gguf", "constructor"])(
    "reports a user-defined model only as custom:<provider>: %s",
    (model) => {
      expect(analyticsModelLabel("claudeAgent", model)).toBe("custom:claudeAgent");
      expect(analyticsModelLabel("codex", model)).toBe("custom:codex");
    },
  );

  it("does not report another provider's built-in model by name", () => {
    expect(analyticsModelLabel("codex", "claude-opus-5-5")).toBe("custom:codex");
  });

  it("reports nothing without a model", () => {
    expect(analyticsModelLabel("codex", undefined)).toBeUndefined();
    expect(analyticsModelLabel("codex", "  ")).toBeUndefined();
  });
});
