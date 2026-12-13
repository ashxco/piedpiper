import { describe, expect, it } from "vitest";

import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  isCollapsedCursorAdjacentToInlineToken,
  isStandaloneUsageLimitsSlashCommand,
  parseStandaloneComposerSlashCommand,
  replaceTextRange,
  resolveComposerLineBoundaryMove,
} from "./composer-logic";
import { INLINE_TERMINAL_CONTEXT_PLACEHOLDER } from "./lib/terminalContext";
import { carryDisplacedCustomAnswerIntoPrompt } from "./pendingUserInput";

describe("detectComposerTrigger", () => {
  it("detects @path trigger at cursor", () => {
    const text = "Please check @src/com";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "path",
      query: "src/com",
      rangeStart: "Please check ".length,
      rangeEnd: text.length,
    });
  });

  it("detects slash command token while typing command name", () => {
    const text = "/mo";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "mo",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("preserves indentation when completing commands and still excludes absolute paths", () => {
    expect(detectComposerTrigger("  /com", 6)).toEqual({
      kind: "slash-command",
      query: "com",
      rangeStart: 2,
      rangeEnd: 6,
    });
    expect(detectComposerTrigger("\n\t/model op", 11)).toEqual({
      kind: "slash-model",
      query: "op",
      rangeStart: 2,
      rangeEnd: 11,
    });
    expect(detectComposerTrigger("  /usr/bin", 6)).toBeNull();
    expect(detectComposerTrigger("see /com", 8)).toBeNull();
  });

  it("detects slash model query after /model", () => {
    const text = "/model spark";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-model",
      query: "spark",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("detects slash model query after a capitalized /Model", () => {
    const text = "/Model spark";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-model",
      query: "spark",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("detects non-model slash commands while typing", () => {
    const text = "/pl";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "pl",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("detects any slash word, so the menu can offer provider commands", () => {
    for (const text of ["/foo", "/compact"]) {
      expect(detectComposerTrigger(text, text.length)).toEqual({
        kind: "slash-command",
        query: text.slice(1),
        rangeStart: 0,
        rangeEnd: text.length,
      });
    }
  });

  it("treats a slash word with a second slash as a path, not a command", () => {
    expect(detectComposerTrigger("/usr/bin", "/usr/bin".length)).toBeNull();
    expect(detectComposerTrigger("/usr/bin", "/usr".length)).toBeNull();
  });

  it("detects @path trigger in the middle of existing text", () => {
    // User typed @ between "inspect " and "in this sentence"
    const text = "Please inspect @in this sentence";
    const cursorAfterAt = "Please inspect @".length;

    const trigger = detectComposerTrigger(text, cursorAfterAt);
    expect(trigger).toEqual({
      kind: "path",
      query: "",
      rangeStart: "Please inspect ".length,
      rangeEnd: cursorAfterAt,
    });
  });

  it.each(["@file.ts:12", "@file.ts:12-14.", "@terminal-1:30", "@file.ts:3:5"])(
    "does not search for a completed line reference %s",
    (text) => {
      expect(detectComposerTrigger(text, text.length)).toBeNull();
    },
  );
  it.each(["请看，@src", "@first，@src"])(
    "opens file suggestions for the last mention in %s",
    (text) => {
      expect(detectComposerTrigger(text, text.length)).toEqual({
        kind: "path",
        query: "src",
        rangeStart: text.length - 4,
        rangeEnd: text.length,
      });
    },
  );
  it("detects @path trigger with query typed mid-text", () => {
    // User typed @sr between "inspect " and "in this sentence"
    const text = "Please inspect @srin this sentence";
    const cursorAfterQuery = "Please inspect @sr".length;

    const trigger = detectComposerTrigger(text, cursorAfterQuery);
    expect(trigger).toEqual({
      kind: "path",
      query: "sr",
      rangeStart: "Please inspect ".length,
      rangeEnd: cursorAfterQuery,
    });
  });

  it.each(["\u3000", "\u00a0"])("detects @path trigger after Unicode space %j", (space) => {
    const prefix = `日本語${space}`;
    const text = `${prefix}@src`;
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "path",
      query: "src",
      rangeStart: prefix.length,
      rangeEnd: text.length,
    });
  });

  it("detects trigger with true cursor even when regex-based mention detection would false-match", () => {
    // MENTION_TOKEN_REGEX can false-match plain text like "@in" as a mention.
    // The fix bypasses it by computing the expanded cursor from the Lexical node tree.
    const text = "Please inspect @in this sentence";
    const cursorAfterAt = "Please inspect @".length;

    const trigger = detectComposerTrigger(text, cursorAfterAt);
    expect(trigger).not.toBeNull();
    expect(trigger?.kind).toBe("path");
    expect(trigger?.query).toBe("");
  });
});

describe("replaceTextRange", () => {
  it("replaces a text range and returns new cursor", () => {
    const replaced = replaceTextRange("hello @src", 6, 10, "");
    expect(replaced).toEqual({
      text: "hello ",
      cursor: 6,
    });
  });
});

describe("expandCollapsedComposerCursor", () => {
  it("keeps cursor unchanged when no mention segment is present", () => {
    expect(expandCollapsedComposerCursor("plain text", 5)).toBe(5);
  });

  it("maps collapsed mention cursor to expanded text cursor", () => {
    const text = "what's in my @AGENTS.md fsfdas";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursorAfterMention = "what's in my @AGENTS.md ".length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("allows path trigger detection to close after selecting a mention", () => {
    const text = "what's in my @AGENTS.md ";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursor = expandCollapsedComposerCursor(text, collapsedCursorAfterMention);

    expect(detectComposerTrigger(text, expandedCursor)).toBeNull();
  });
});

describe("collapseExpandedComposerCursor", () => {
  it("keeps cursor unchanged when no mention segment is present", () => {
    expect(collapseExpandedComposerCursor("plain text", 5)).toBe(5);
  });

  it("maps expanded mention cursor back to collapsed cursor", () => {
    const text = "what's in my @AGENTS.md fsfdas";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursorAfterMention = "what's in my @AGENTS.md ".length;

    expect(collapseExpandedComposerCursor(text, expandedCursorAfterMention)).toBe(
      collapsedCursorAfterMention,
    );
  });

  it("keeps replacement cursors aligned when another mention already exists earlier", () => {
    const text = "open @AGENTS.md then @src/index.ts ";
    const expandedCursor = text.length;
    const collapsedCursor = collapseExpandedComposerCursor(text, expandedCursor);

    expect(collapsedCursor).toBe("open ".length + 1 + " then ".length + 2);
    expect(expandCollapsedComposerCursor(text, collapsedCursor)).toBe(expandedCursor);
  });
});

describe("clampCollapsedComposerCursor", () => {
  it("clamps to collapsed prompt length when mentions are present", () => {
    const text = "open @AGENTS.md then ";

    expect(clampCollapsedComposerCursor(text, text.length)).toBe(
      "open ".length + 1 + " then ".length,
    );
    expect(clampCollapsedComposerCursor(text, Number.POSITIVE_INFINITY)).toBe(
      "open ".length + 1 + " then ".length,
    );
  });
});

describe("replaceTextRange trailing space consumption", () => {
  it("double space after insertion when replacement ends with space", () => {
    // Simulates: "and then |@AG| summarize" where | marks replacement range
    // The replacement is "@AGENTS.md " (with trailing space)
    // But if we don't extend rangeEnd, the existing space stays
    const text = "and then @AG summarize";
    const rangeStart = "and then ".length;
    const rangeEnd = "and then @AG".length;

    // Without consuming trailing space: double space
    const withoutConsume = replaceTextRange(text, rangeStart, rangeEnd, "@AGENTS.md ");
    expect(withoutConsume.text).toBe("and then @AGENTS.md  summarize");

    // With consuming trailing space: single space
    const extendedEnd = text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
    const withConsume = replaceTextRange(text, rangeStart, extendedEnd, "@AGENTS.md ");
    expect(withConsume.text).toBe("and then @AGENTS.md summarize");
  });
});

describe("isCollapsedCursorAdjacentToInlineToken", () => {
  it("returns false when no mention exists", () => {
    expect(isCollapsedCursorAdjacentToInlineToken("plain text", 6, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken("plain text", 6, "right")).toBe(false);
  });

  it("keeps @query typing non-adjacent while no mention pill exists", () => {
    const text = "hello @pac";
    expect(isCollapsedCursorAdjacentToInlineToken(text, text.length, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, text.length, "right")).toBe(false);
  });

  it("detects left adjacency only when cursor is directly after a mention", () => {
    const text = "open @AGENTS.md next";
    const mentionStart = "open ".length;
    const mentionEnd = mentionStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd + 1, "left")).toBe(false);
  });

  it("detects right adjacency only when cursor is directly before a mention", () => {
    const text = "open @AGENTS.md next";
    const mentionStart = "open ".length;
    const mentionEnd = mentionStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart, "right")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd, "right")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart - 1, "right")).toBe(false);
  });

  it("treats terminal pills as inline tokens for adjacency checks", () => {
    const text = `open ${INLINE_TERMINAL_CONTEXT_PLACEHOLDER} next`;
    const tokenStart = "open ".length;
    const tokenEnd = tokenStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenEnd, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenStart, "right")).toBe(true);
  });
});

describe("parseStandaloneComposerSlashCommand", () => {
  it("leaves /compact to reach the server as a message", () => {
    expect(parseStandaloneComposerSlashCommand("/compact")).toBeNull();
  });

  it("parses standalone /plan command", () => {
    expect(parseStandaloneComposerSlashCommand(" /plan ")).toBe("plan");
  });

  it("parses standalone /default command", () => {
    expect(parseStandaloneComposerSlashCommand("/default")).toBe("default");
  });

  it("ignores slash commands with extra message text", () => {
    expect(parseStandaloneComposerSlashCommand("/plan explain this")).toBeNull();
  });
});

describe("isStandaloneUsageLimitsSlashCommand", () => {
  it("matches only the exact command", () => {
    expect(isStandaloneUsageLimitsSlashCommand(" /usage-limits ")).toBe(true);
    expect(isStandaloneUsageLimitsSlashCommand("/USAGE-LIMITS")).toBe(true);
    expect(isStandaloneUsageLimitsSlashCommand("/usage-limits please")).toBe(false);
    expect(isStandaloneUsageLimitsSlashCommand("/usage")).toBe(false);
  });

  it("stays out of the interaction mode parser", () => {
    expect(parseStandaloneComposerSlashCommand("/usage-limits")).toBeNull();
  });

  it("keeps the hyphen in the slash trigger query", () => {
    expect(detectComposerTrigger("/usage-li", "/usage-li".length)).toMatchObject({
      kind: "slash-command",
      query: "usage-li",
    });
  });
});

describe("quoted mention cursor mapping", () => {
  const text = 'what is in @"My File.md" please';
  const collapsedCursorAfterMention = "what is in ".length + 2;
  const expandedCursorAfterMention = 'what is in @"My File.md" '.length;

  it("maps collapsed quoted mention cursor to expanded text cursor", () => {
    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("maps expanded quoted mention cursor back to collapsed cursor", () => {
    expect(collapseExpandedComposerCursor(text, expandedCursorAfterMention)).toBe(
      collapsedCursorAfterMention,
    );
  });

  it("uses the raw token length for a needlessly quoted simple path", () => {
    const quoted = 'see @"src/a.ts" now';
    const collapsedEnd = "see ".length + 1 + " now".length;
    expect(expandCollapsedComposerCursor(quoted, collapsedEnd)).toBe(quoted.length);
    expect(collapseExpandedComposerCursor(quoted, quoted.length)).toBe(collapsedEnd);
  });

  it("maps cursors around a quoted path that begins with @", () => {
    const scoped = 'see @"@types/global.d.ts" now';
    const collapsedEnd = "see ".length + 1 + " now".length;
    expect(expandCollapsedComposerCursor(scoped, collapsedEnd)).toBe(scoped.length);
    expect(collapseExpandedComposerCursor(scoped, scoped.length)).toBe(collapsedEnd);
  });
});

const makeKeyEvent = (
  value: string,
  overrides: Partial<{
    altKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    keyCode: number;
  }> = {},
) => ({
  key: value,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  isComposing: false,
  keyCode: 0,
  ...overrides,
});

describe("resolveComposerLineBoundaryMove", () => {
  it("maps Home/End to line boundaries on macOS", () => {
    expect(resolveComposerLineBoundaryMove(makeKeyEvent("Home"), "MacIntel")).toEqual({
      alter: "move",
      direction: "backward",
    });
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("End", { shiftKey: true }), "MacIntel"),
    ).toEqual({
      alter: "extend",
      direction: "forward",
    });
  });

  it("leaves other platforms, keys, modifiers and IME composition alone", () => {
    expect(resolveComposerLineBoundaryMove(makeKeyEvent("Home"), "Win32")).toBeNull();
    expect(resolveComposerLineBoundaryMove(makeKeyEvent("ArrowLeft"), "MacIntel")).toBeNull();
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("End", { metaKey: true }), "MacIntel"),
    ).toBeNull();
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("Home", { altKey: true }), "MacIntel"),
    ).toBeNull();
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("Home", { ctrlKey: true }), "MacIntel"),
    ).toBeNull();
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("End", { isComposing: true }), "MacIntel"),
    ).toBeNull();
    expect(
      resolveComposerLineBoundaryMove(makeKeyEvent("End", { keyCode: 229 }), "MacIntel"),
    ).toBeNull();
  });
});

describe("composerStateAtPromptEnd", () => {
  it("puts the caret at the end of a restored draft", () => {
    const prompt = carryDisplacedCustomAnswerIntoPrompt("first half\n", "second half");
    expect(composerStateAtPromptEnd(prompt)).toEqual({ cursor: prompt.length, trigger: null });
  });

  it("collapses mention chips so the next keystroke lands after the draft", () => {
    const prompt = "see @AGENTS.md please";
    expect(composerStateAtPromptEnd(prompt).cursor).toBe("see ".length + 1 + " please".length);
  });

  it("keeps a trailing mention trigger when the draft ends with @", () => {
    const prompt = "look at @";
    expect(composerStateAtPromptEnd(prompt)).toEqual({
      cursor: prompt.length,
      trigger: { kind: "path", query: "", rangeStart: "look at ".length, rangeEnd: prompt.length },
    });
  });
});
