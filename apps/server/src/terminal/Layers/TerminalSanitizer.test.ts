import { describe, expect, it } from "vitest";

import {
  MAX_HELD_SEQUENCE_LENGTH,
  sanitizeTerminalHistoryChunk,
  unfinishedSequenceReplay,
} from "./TerminalSanitizer";

function sanitizeChunks(chunks: ReadonlyArray<string>): { text: string; pending: string } {
  let pending = "";
  let text = "";
  for (const chunk of chunks) {
    const result = sanitizeTerminalHistoryChunk(pending, chunk);
    text += result.visibleText;
    pending = result.pendingControlSequence;
  }
  return { text, pending };
}

describe("sanitizeTerminalHistoryChunk", () => {
  it("strips DECID and queries with embedded controls at every chunk boundary", () => {
    for (const query of [
      "\u001bZ",
      "\u001b[>\u0007\u000a0c",
      "\u009b?\u00075u",
      "\u001b[?12\u007f$p",
    ]) {
      const expected = query.includes("\u000a")
        ? "\u0007\u000a"
        : query.includes("\u0007")
          ? "\u0007"
          : "";
      for (let split = 0; split <= query.length; split++) {
        expect(sanitizeChunks([query.slice(0, split), query.slice(split)])).toEqual({
          text: expected,
          pending: "",
        });
      }
    }
    expect(sanitizeChunks(["\u001b#Z"])).toEqual({ text: "\u001b#Z", pending: "" });
  });

  it("strips primary, secondary and tertiary Device Attributes queries", () => {
    expect(sanitizeChunks(["a\u001b[c\u001b[0c\u001b[>c\u001b[>0c\u001b[=c\u001b[=0cb"])).toEqual({
      text: "ab",
      pending: "",
    });
  });

  it("keeps BEL inside DCS, PM and APC strings until ST", () => {
    for (const prefix of ["\u001bP", "\u001b^", "\u001b_", "\u0090", "\u009e", "\u009f"]) {
      const sequence = `${prefix}payload\u0007more\u001b\\`;
      for (let split = 0; split <= sequence.length; split++) {
        expect(sanitizeChunks([sequence.slice(0, split), sequence.slice(split)])).toEqual({
          text: sequence,
          pending: "",
        });
      }
    }
    expect(sanitizeChunks(["\u001bP$q\u0007tail\u001b\\ok"])).toEqual({ text: "ok", pending: "" });
  });

  it("returns plain output unchanged without parsing it", () => {
    const data = "café\t界🙂\u0007\u009c\u0085 plain\r\n".repeat(64);
    const result = sanitizeTerminalHistoryChunk("", data);
    expect(result).toEqual({ visibleText: data, pendingControlSequence: "" });
  });

  it("retains plain Unicode and control characters around a split query", () => {
    const before = "café\t界🙂\u0007\u009c\u0085";
    const after = "é\r\n";
    expect(sanitizeChunks([before, "\u001b[5", `n${after}`])).toEqual({
      text: before + after,
      pending: "",
    });
  });

  it("keeps printable runs between styling sequences intact", () => {
    const data = "\u001b[31mred text\u001b[0m and \u009b1mbold\u009b0m plain";
    expect(sanitizeChunks([data])).toEqual({ text: data, pending: "" });
  });

  it("does not rescan the pending prefix of large chunked OSC 52 and DCS strings", () => {
    const sequences = [
      { prefix: `\u001b]52;c;${"YWJj".repeat(16_384)}\u001b`, terminator: "\\" },
      { prefix: `\u0090q${"?".repeat(65_536)}`, terminator: "\u009c" },
    ];
    const stripped = "\u001b]11;?\u0007\u0090$q m\u009c";
    const preserved = "\u001b[31m\u009d52;c;YWJj\u009c";
    const expected =
      sequences.map(({ prefix, terminator }) => prefix + terminator + preserved).join("") +
      "done\n";

    const charCodeAt = String.prototype.charCodeAt;
    let largeStringReads = 0;
    let result: { text: string; pending: string };
    try {
      // eslint-disable-next-line no-extend-native -- Count reads without retaining spy call records.
      String.prototype.charCodeAt = function (this: string, index: number) {
        if (this.length > 4_096) largeStringReads += 1;
        return charCodeAt.call(this, index);
      };
      const chunks: Array<string> = [];
      for (const { prefix, terminator } of sequences) {
        for (let offset = 0; offset < prefix.length; offset += 4_096) {
          chunks.push(prefix.slice(offset, offset + 4_096));
        }
        chunks.push(terminator + stripped + preserved);
      }
      chunks.push("done\n");
      result = sanitizeChunks(chunks);
    } finally {
      // eslint-disable-next-line no-extend-native -- Restore the counting hook.
      String.prototype.charCodeAt = charCodeAt;
    }

    expect(result).toEqual({ text: expected, pending: "" });
    expect(largeStringReads).toBeLessThan(2 * expected.length);
  });

  it("drops OSC 4 palette queries and keeps palette setters", () => {
    // A query with its own terminator is replaced by ST, which also ends a title its ESC cut short.
    expect(
      sanitizeChunks(["a\u001b]4;1;?\u0007b\u009d4;1;?;2;?\u009cc\u001b]4;7;?\u001b\\d"]),
    ).toEqual({ text: "a\u001b\\b\u001b\\c\u001b\\d", pending: "" });
    const kept =
      // A colour set beside a query, a plain setter, and a query the next ESC cuts short.
      "\u001b]4;1;red;2;?\u0007\u001b]4;1;rgb:ff/00/00\u001b\\\u001b]4;3;?\u001b]0;x\u0007";
    expect(sanitizeChunks([kept])).toEqual({ text: kept, pending: "" });
    // C0 controls and empty fields inside the query are skipped; CAN ends it.
    expect(sanitizeChunks(["\u001b]0;t\u001b]\n4;1;?;;2;?;3\u0018done"])).toEqual({
      text: "\u001b]0;t\u001b\\done",
      pending: "",
    });
    const query = "\u001b]4;1;?\u001b\\";
    for (let split = 0; split <= query.length; split++) {
      expect(sanitizeChunks([query.slice(0, split), query.slice(split)])).toEqual({
        text: "\u001b\\",
        pending: "",
      });
    }
  });

  it("keeps short RGB colour setters and strips colour reports and queries", () => {
    const setters = "\u001b]11;rgb:44/55/66\u0007\u001b]12;rgb:A/BC/def\u001b\\";
    expect(
      sanitizeChunks([
        `${setters}\u001b]11;rgb:ffff/ffff/ffff\u0007\u001b]10;rgb:1/2/3\n;?\u0007\u001b]10;?\u0007`,
      ]),
    ).toEqual({ text: setters, pending: "" });
  });

  it("stops holding a control sequence that outgrows its limit", () => {
    const limit = MAX_HELD_SEQUENCE_LENGTH;
    // No final byte for a CSI and no terminator for a string.
    const filler = "0123456789 123\r\n".repeat(64);
    const fed = filler.repeat(Math.ceil(limit / filler.length) + 2);
    // The terminal runs the line breaks inside a CSI while it waits for the final byte.
    const lineBreaks = fed.replaceAll(/[^\r\n]/g, "");
    for (const { name, open, end, history } of [
      { name: "OSC, BEL", open: ["\u001b]0;"], end: ["\u0007"], history: "\u001b\\" },
      { name: "C1 OSC, C1 ST", open: ["\u009d0;"], end: ["\u009c"], history: "\u001b\\" },
      {
        name: "OSC, split ST",
        open: ["\u001b]0;"],
        end: ["\u001b", "\\\u001b[31m"],
        history: "\u001b\\\u001b[31m",
      },
      {
        name: "DCS, ESC of the next sequence",
        open: ["\u001bPstuck"],
        end: ["\u001b", "[31m"],
        history: "\u001b\\\u001b[31m",
      },
      // The dropped CSI's ESC ended the title, so history ends it too. Its final byte would have
      // made it a query that the replay answers.
      {
        name: "CSI after a title its ESC cuts short",
        open: ["\u001b]0;title", "\u001b["],
        end: ["\n6n"],
        history: `\u001b]0;title\u001b\\${lineBreaks}\n`,
      },
      {
        name: "CSI, ESC",
        open: ["\u001b["],
        end: ["\n\u001b[31m"],
        history: `\u001b\\${lineBreaks}\n\u001b[31m`,
      },
      {
        name: "C1 CSI, final byte",
        open: ["\u009b"],
        end: ["m"],
        history: `\u001b\\${lineBreaks}`,
      },
    ]) {
      let held = "";
      let visible = "";
      const feed = (data: string) => {
        const sanitized = sanitizeTerminalHistoryChunk(held, data);
        held = sanitized.pendingControlSequence;
        visible += sanitized.visibleText;
      };

      feed("before\n");
      for (const data of open) feed(data);
      for (let offset = 0; offset < fed.length; offset += filler.length) {
        feed(fed.slice(offset, offset + filler.length));
      }
      expect(held.length, name).toBeLessThanOrEqual(3);
      // A snapshot replays only the introducer of the sequence the terminal is still inside.
      expect(unfinishedSequenceReplay(held), name).toBe(held.slice(1));

      for (const data of end) feed(data);
      feed("after\n");
      expect(held, name).toBe("");
      expect(visible, name).toBe(`before\n${history}after\n`);
    }

    // Held text of exactly the limit stays held, and a sequence that ends in the chunk where it
    // passes the limit is kept whole.
    for (const atLimit of ["\u001b]".padEnd(limit, "0"), "\u001b[".padEnd(limit, "0")]) {
      expect(sanitizeTerminalHistoryChunk("", atLimit)).toEqual({
        visibleText: "",
        pendingControlSequence: atLimit,
      });
      const ended = `${atLimit}0${atLimit[1] === "]" ? "\u0007" : "m"}`;
      expect(sanitizeTerminalHistoryChunk("", ended)).toEqual({
        visibleText: ended,
        pendingControlSequence: "",
      });
    }

    // An unfinished escape sequence keeps only its first four intermediates.
    const escape = '\u001b!"#$';
    expect(sanitizeTerminalHistoryChunk(escape, "%&")).toEqual({
      visibleText: "",
      pendingControlSequence: escape,
    });
    expect(sanitizeTerminalHistoryChunk(escape, "%&B")).toEqual({
      visibleText: `${escape}%&B`,
      pendingControlSequence: "",
    });

    // A completed escape sequence stays when another ESC follows it at once.
    for (const kept of ["OLD\u001bc\u001b[31mNEW", "abc\u001b7\u001b[2;5HB\u001b8Z"]) {
      expect(sanitizeTerminalHistoryChunk("", kept)).toEqual({
        visibleText: kept,
        pendingControlSequence: "",
      });
    }
  });

  it("replays the unfinished sequence a snapshot starts inside", () => {
    expect(unfinishedSequenceReplay("")).toBe("");
    expect(unfinishedSequenceReplay("\u001b]0;ti")).toBe("\u001b]0;ti");
    // A long string would add its size to every resync, so its payload is left out.
    expect(unfinishedSequenceReplay(`\u001b]0;${"x".repeat(4_096)}`)).toBe("\u001b]");
    expect(unfinishedSequenceReplay(`\u009d0;${"x".repeat(4_096)}\u001b`)).toBe("\u009d\u001b");
  });
});
