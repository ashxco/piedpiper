import { describe, expect, it } from "vitest";

import { approvalTextParts } from "./approvalText";

const named = (text: string) =>
  approvalTextParts(text)
    .map((part) => (part.named ? `<${part.text}>` : part.text))
    .join("");

describe("approvalTextParts", () => {
  it("names the characters of an approval that a screen would not draw", () => {
    expect(named("echo one\rtwo\r\n\tthree")).toBe("echo one<\\r>two<\\r>\n\tthree");
    expect(named("a\b\u001B[2K\u0000\u007F\u0085\u000B\u000C")).toBe(
      "a<\\b\\e>[2K<U+0000U+007FU+0085U+000BU+000C>",
    );
    expect(named("a b c‮d⁧e​f‍g\u{E0072}")).toBe(
      "a<U+2028>b<U+2029>c<U+202E>d<U+2067>e<U+200B>f<U+200D>g<U+E0072>",
    );
    expect(named("a︀ a\u{E0100} é͏ ㅤ a᠋ ᠎ ؜")).toBe(
      "a<U+FE00> a<U+E0100> é<U+034F> <U+3164> a<U+180B> <U+180E> <U+061C>",
    );
    // Every drawn character stays: plain text, accents, a line feed and a tab.
    const drawn = "git commit -m 'café é 漢字 نمی'\n\tgit push";
    expect(approvalTextParts(drawn)).toEqual([{ text: drawn }]);
    expect(approvalTextParts("")).toEqual([]);
  });

  it("leaves a joiner or a presentation selector alone only inside an emoji", () => {
    const unchanged = (text: string) => expect(approvalTextParts(text)).toEqual([{ text }]);

    // A joiner directly between two emoji, after the first one's selector or skin tone too.
    unchanged("\u{1F469}‍\u{1F4BB} \u{1F9D1}\u{1F3FD}‍\u{1F4BB} \u{1F44B}\u{1F3FD}");
    unchanged("\u{1F3F3}️‍\u{1F308} \u{1F441}️‍\u{1F5E8}️");
    // A presentation selector directly after an emoji or in a keycap.
    unchanged("❤️ ❤︎ 1️⃣ #️⃣");

    // The same characters anywhere else.
    expect(named("نمی‌خواهم ه‍")).toBe("نمی<U+200C>خواهم ه<U+200D>");
    expect(named("cat 'safe—‍.txt' x ‍a‍")).toBe("cat 'safe—<U+200D>.txt' x <U+200D>a<U+200D>");
    expect(named("a️b︎ 1️ 漢️ ️")).toBe("a<U+FE0F>b<U+FE0E> 1<U+FE0F> 漢<U+FE0F> <U+FE0F>");
    // An emoji on one side only, a non-joiner, and a second joiner or selector.
    expect(named("\u{1F469}‍.txt x‍\u{1F4BB} \u{1F469}‌\u{1F4BB} \u{1F469}‍")).toBe(
      "\u{1F469}<U+200D>.txt x<U+200D>\u{1F4BB} \u{1F469}<U+200C>\u{1F4BB} \u{1F469}<U+200D>",
    );
    expect(named("\u{1F469}‍‍\u{1F4BB} ❤️️")).toBe("\u{1F469}<U+200DU+200D>\u{1F4BB} ❤️<U+FE0F>");
    // A skin tone is a drawn character, not an emoji to join or to select a presentation of.
    expect(named("a\u{1F3FD}‍\u{1F4BB} \u{1F469}‍\u{1F3FD} \u{1F44B}\u{1F3FD}️")).toBe(
      "a\u{1F3FD}<U+200D>\u{1F4BB} \u{1F469}<U+200D>\u{1F3FD} \u{1F44B}\u{1F3FD}<U+FE0F>",
    );
    // Tag characters are named, in a flag as well.
    expect(named("\u{1F3F4}\u{E0067}\u{E0062}\u{E007F}")).toBe("\u{1F3F4}<U+E0067U+E0062U+E007F>");
  });

  it("merges named characters that stand together into one part", () => {
    expect(approvalTextParts("a\r\r‍b\u001B\nc\b")).toEqual([
      { text: "a" },
      { text: "\\r\\rU+200D", named: true },
      { text: "b" },
      { text: "\\e", named: true },
      { text: "\nc" },
      { text: "\\b", named: true },
    ]);
    // A joiner inside an emoji is not named and ends the run before it.
    expect(approvalTextParts("\r\u{1F469}‍\u{1F4BB}‍\r")).toEqual([
      { text: "\\r", named: true },
      { text: "\u{1F469}‍\u{1F4BB}" },
      { text: "U+200D\\r", named: true },
    ]);
    expect(approvalTextParts("\r‍\u001B\r")).toEqual([{ text: "\\rU+200D\\e\\r", named: true }]);
  });
});
