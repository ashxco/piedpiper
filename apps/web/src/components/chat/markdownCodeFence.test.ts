import { describe, expect, it } from "vitest";

import { isClosedCodeFence } from "./markdownCodeFence";

describe("isClosedCodeFence", () => {
  it.each(["\n", "\r\n", "\r"])("tells closed from unclosed fences with %j line endings", (eol) => {
    for (const closed of [false, true]) {
      const source = ["```sh", "echo hi", ...(closed ? ["```"] : [])].join(eol);
      const node = { position: { start: { offset: 0 }, end: { offset: source.length } } };
      expect(isClosedCodeFence(node, source, "echo hi\n")).toBe(closed);
    }
  });

  it("does not take a CRLF stream cut after its CR for a closed fence", () => {
    const source = "```\r\n```\r";
    const node = { position: { start: { offset: 0 }, end: { offset: source.length } } };
    expect(isClosedCodeFence(node, source, "```\n")).toBe(false);
  });
});
