import { describe, expect, it } from "vitest";

import {
  claudeAutoMemoryRestores,
  isUnchangedSinceRemovedWrite,
} from "./claudeAutoMemoryRollback.ts";

const MEMORY = "/home/u/.claude/projects/-repo/memory";
const line = (uuid: string, parentUuid: string | null, toolUseResult?: unknown) =>
  JSON.stringify({ type: "user", uuid, parentUuid, isSidechain: false, toolUseResult });

const restores = (
  transcriptLines: ReadonlyArray<string>,
  cursorUuid: string | null,
  headUuid?: string,
) =>
  claudeAutoMemoryRestores({
    transcriptLines,
    headUuid,
    cursorUuid,
    isMemoryPath: (filePath) => filePath.startsWith(`${MEMORY}/`),
  });

describe("claudeAutoMemoryRestores", () => {
  it("leaves inherited memory writes alone when reverting a whole fork", () => {
    const path = MEMORY + "/note.md";
    expect(
      restores(
        [
          JSON.stringify({
            uuid: "fork",
            forkedFrom: { sessionId: "original" },
            toolUseResult: { filePath: path, content: "kept", originalFile: null },
          }),
          line("local", "fork", { filePath: path, content: "new", originalFile: "kept" }),
        ],
        null,
      ),
    ).toEqual([{ filePath: path, expected: "new", restore: "kept" }]);
  });

  it("follows logical parents across malformed lines, unrelated writes and sidechains", () => {
    expect(
      restores(
        [
          line("cursor", null),
          line("other", "cursor", { filePath: "/tmp/a", content: "x", originalFile: null }),
          JSON.stringify({
            uuid: "note",
            logicalParentUuid: "other",
            toolUseResult: { filePath: MEMORY + "/note.md", content: "🗂️", originalFile: null },
          }),
          "",
          "{",
          JSON.stringify({ uuid: "ignored", isSidechain: true }),
        ],
        "cursor",
      ),
    ).toEqual([{ filePath: MEMORY + "/note.md", expected: "🗂️", restore: null }]);
  });

  const transcript = [
    line("a", null, {
      type: "create",
      filePath: `${MEMORY}/kept.md`,
      content: "kept",
      originalFile: null,
    }),
    line("cursor", "a"),
    line("b", "cursor", {
      type: "create",
      filePath: `${MEMORY}/MEMORY.md`,
      content: "- pineapple\n",
      originalFile: null,
    }),
    line("c", "b", {
      type: "update",
      filePath: "/repo/a.txt",
      content: "alpha\nbeta\n",
      originalFile: "alpha\n",
    }),
    line("d", "c", {
      filePath: `${MEMORY}/MEMORY.md`,
      oldString: "pineapple",
      newString: "mango",
      originalFile: "- pineapple\n",
    }),
    line("e", "d", {
      type: "update",
      filePath: `${MEMORY}/kept.md`,
      content: "kept, then pineapple",
      originalFile: "kept",
    }),
    JSON.stringify({ type: "assistant", uuid: "side", parentUuid: "e", isSidechain: true }),
    "not json",
  ];

  it("undoes only the memory writes after the cursor, back to their state before it", () => {
    expect(restores(transcript, "cursor")).toEqual([
      { filePath: `${MEMORY}/kept.md`, expected: "kept, then pineapple", restore: "kept" },
      { filePath: `${MEMORY}/MEMORY.md`, expected: "- mango\n", restore: null },
    ]);
  });

  it("walks the whole active branch when no turn is kept", () => {
    expect(restores(transcript, null).map((restore) => restore.restore)).toEqual([null, null]);
  });

  it("follows an explicit head instead of the last entry", () => {
    const abandoned = [
      ...transcript,
      line("x", "a", {
        type: "create",
        filePath: `${MEMORY}/other.md`,
        content: "other",
        originalFile: null,
      }),
    ];
    expect(restores(abandoned, "cursor", "e")).toHaveLength(2);
    // The last entry's branch never passes the cursor, so nothing is safe to undo.
    expect(restores(abandoned, "cursor")).toEqual([]);
  });

  it("stops on a parent cycle without reaching the cursor", () => {
    expect(restores([line("p", "q"), line("q", "p")], "cursor")).toEqual([]);
  });

  it("ignores the modified stamp Claude adds to a note, but not other changes", () => {
    const restore = {
      filePath: `${MEMORY}/note.md`,
      expected: "---\nmetadata:\n  modified: 2026-01-01T00:00:00Z\n---\npineapple\n",
      restore: null,
    };
    const stamped = "---\nmetadata:\n  modified: 2026-01-01T00:00:09Z\n---\npineapple\n";
    expect(isUnchangedSinceRemovedWrite(stamped, restore)).toBe(true);
    expect(isUnchangedSinceRemovedWrite(stamped.replace("pineapple", "mango"), restore)).toBe(
      false,
    );
    expect(isUnchangedSinceRemovedWrite(undefined, restore)).toBe(false);
    const body = { ...restore, expected: "pineapple\nmodified: false\n" };
    expect(isUnchangedSinceRemovedWrite("pineapple\nmodified: true\n", body)).toBe(false);
  });

  it("keeps another session's write that landed between two removed writes", () => {
    const interleaved = [
      line("cursor", null),
      line("a", "cursor", {
        type: "update",
        filePath: `${MEMORY}/MEMORY.md`,
        content: "a",
        originalFile: "old",
      }),
      line("b", "a", {
        type: "update",
        filePath: `${MEMORY}/MEMORY.md`,
        content: "c",
        originalFile: "b",
      }),
    ];
    expect(restores(interleaved, "cursor")).toEqual([
      { filePath: `${MEMORY}/MEMORY.md`, expected: "c", restore: "b" },
    ]);
  });
});
