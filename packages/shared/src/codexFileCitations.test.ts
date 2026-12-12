import { expect, it } from "vitest";
import { codexFileCitationMarkdown, resolveCodexFileCitationLink } from "./codexFileCitations";

it("preserves URL parameters and an existing fragment while keeping local paths literal", () => {
  const url = "https://example.com/a%20b.ts?tag=x&sort=y#code";
  const link = resolveCodexFileCitationLink({ path: url, line_range_start: "2" });
  expect(link?.href).toBe(url);
  expect(codexFileCitationMarkdown(link!)).toContain("(<" + url + ">)");
  expect(resolveCodexFileCitationLink({ path: "/a?#.ts", line_range_start: "2" })?.href).toBe(
    "/a%3F%23.ts#L2",
  );
});
