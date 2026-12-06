import { describe, expect, it } from "vitest";

import { terminalSelectionLineRange } from "./terminalSelectionLineRange";

describe("terminalSelectionLineRange", () => {
  it("numbers the rows of a plain selection from its start row", () => {
    expect(terminalSelectionLineRange(4, "alpha\nbeta\ngamma")).toEqual({
      lineStart: 5,
      lineEnd: 7,
    });
  });

  it("numbers only the rows of a selection that hold text", () => {
    // Dragged from a blank row above `alpha` to a blank row below `end`.
    expect(terminalSelectionLineRange(1, "\nalpha\r\nbeta\n\nend\n")).toEqual({
      lineStart: 3,
      lineEnd: 6,
    });
  });

  it("keeps a single row on its own line", () => {
    expect(terminalSelectionLineRange(0, "alpha")).toEqual({ lineStart: 1, lineEnd: 1 });
    expect(terminalSelectionLineRange(2, "\n\nalpha\n")).toEqual({ lineStart: 5, lineEnd: 5 });
  });
});
