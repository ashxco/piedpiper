import { type ServerConfigIssue } from "@piedpiper/contracts";
import { describe, expect, it } from "vitest";

import { createKeybindingsToastGate } from "./keybindingsIssueToast";

const issues = (...messages: string[]): ServerConfigIssue[] =>
  messages.map((message, index) => ({ kind: "keybindings.invalid-entry", message, index }));

describe("createKeybindingsToastGate", () => {
  it("always reports a keybindings file reload", () => {
    const gate = createKeybindingsToastGate();
    expect(gate.decide({ reloaded: true, issues: [] })).toEqual({ kind: "success" });
    expect(gate.decide({ reloaded: true, issues: issues("bad shortcut") })).toEqual({
      kind: "invalid",
      message: "bad shortcut",
    });
    expect(gate.decide({ reloaded: true, issues: issues("bad shortcut") })).toEqual({
      kind: "invalid",
      message: "bad shortcut",
    });
  });

  it("warns once per distinct invalid file reported in connection snapshots", () => {
    const gate = createKeybindingsToastGate();
    const snapshot = (...messages: string[]) =>
      gate.decide({ reloaded: false, issues: issues(...messages) });

    expect(snapshot("unknown command")).toEqual({ kind: "invalid", message: "unknown command" });
    // A reconnect re-sends the same snapshot.
    expect(snapshot("unknown command")).toBeNull();
    expect(gate.decide({ reloaded: true, issues: issues("bad shortcut") })).toEqual({
      kind: "invalid",
      message: "bad shortcut",
    });
    expect(snapshot("bad shortcut")).toBeNull();
    // A valid file is never announced by a snapshot, and clears the remembered problem.
    expect(snapshot()).toBeNull();
    expect(snapshot("bad shortcut")).toEqual({ kind: "invalid", message: "bad shortcut" });
  });
});
