import { describe, expect, it } from "vitest";

import {
  collectWrappedTerminalLinkLine,
  createTerminalLinkModifierState,
  extractTerminalLinks,
  isTerminalLinkActivation,
  isTerminalUrl,
  MAX_WRAPPED_TERMINAL_LINK_ROWS_AROUND_ANCHOR,
  resolvePathLinkTarget,
  resolveTerminalHyperlinkTarget,
  resolveWrappedTerminalLinkRange,
  wrappedTerminalLinkRangeIntersectsBufferLine,
  type TerminalBufferLineLike,
} from "./terminal-links";

function createBufferLine(text: string, isWrapped = false): TerminalBufferLineLike {
  return {
    isWrapped,
    translateToString: (trimRight = false) => (trimRight ? text.replace(/\s+$/u, "") : text),
  };
}

// Mirrors xterm: a wide character takes a width-2 cell then an empty width-0 tail; "" is an empty cell.
type CellSpec = string | { chars: string; width: number };

function createCellLine(cells: CellSpec[], isWrapped = false): TerminalBufferLineLike {
  const expanded = cells.flatMap((cell) => {
    if (typeof cell === "string") return [{ chars: cell, width: 1 }];
    return cell.width === 2 ? [cell, { chars: "", width: 0 }] : [cell];
  });
  return {
    isWrapped,
    length: expanded.length,
    getCell: (x) => {
      const cell = expanded[x];
      return cell && { getChars: () => cell.chars, getWidth: () => cell.width };
    },
    translateToString: (trimRight = false) => {
      const text = expanded
        .filter((cell) => cell.width > 0)
        .map((cell) => cell.chars || " ")
        .join("");
      return trimRight ? text.replace(/\s+$/u, "") : text;
    },
  };
}

const wide = (chars: string) => ({ chars, width: 2 });

function linkRange(lines: TerminalBufferLineLike[], bufferLineNumber = 1) {
  const wrappedLine = collectWrappedTerminalLinkLine(bufferLineNumber, (index) => lines[index]);
  if (!wrappedLine) throw new Error("Expected wrapped terminal line to be present.");
  const [match] = extractTerminalLinks(wrappedLine.text);
  if (!match) throw new Error(`Expected a link in ${wrappedLine.text}`);
  return { text: match.text, range: resolveWrappedTerminalLinkRange(wrappedLine, match) };
}

describe("extractTerminalLinks", () => {
  it.each([
    ["/Users/jane/My App", "/Users/jane/My App/src/index.ts:12:7"],
    [String.raw`C:\Users\Jane Doe\app`, String.raw`C:\Users\Jane Doe\app\src\index.ts:12`],
    [String.raw`C:\Work\My App`, "C:/Work/My App/src/index.ts:12"],
    ["/Users/jane/My [App](v1)", "/Users/jane/My [App](v1)/src/index.ts:12"],
    ["/Users/jane/My App", "/Users/jane/My App/src/foo[bar](baz).ts"],
    ["/Users/jane/My App", "/Users/jane/My App/src/foo](baz).ts"],
  ])(
    "finds an unquoted path under the terminal's folder %s, whose name has a space",
    (folder, text) => {
      for (const line of [
        text,
        `    at run (${text})`,
        `error at ${text}: failed`,
        `**${text}**`,
        `${text}。次へ`,
      ]) {
        const start = line.indexOf(text);
        expect(extractTerminalLinks(line, folder)).toEqual([
          { kind: "path", text, start, end: start + text.length },
        ]);
      }
    },
  );

  it("ends a path under the terminal's spaced folder at a Markdown link destination", () => {
    expect(
      extractTerminalLinks(
        "[see /Users/jane/My App/src/index.ts](https://example.com)",
        "/Users/jane/My App",
      ),
    ).toEqual([
      { kind: "path", text: "/Users/jane/My App/src/index.ts", start: 5, end: 36 },
      { kind: "url", text: "https://example.com", start: 38, end: 57 },
    ]);
  });

  it("does not read a sibling folder as the terminal's folder", () => {
    expect(
      extractTerminalLinks("/Users/jane/My Apps/a.ts", "/Users/jane/My App").map(
        (link) => link.text,
      ),
    ).toEqual(["/Users/jane/My", "Apps/a.ts"]);
  });

  it.each([
    ["See “https://example.com/docs” for details", "https://example.com/docs"],
    ["see ‘/tmp/dir/notes.md’ now", "/tmp/dir/notes.md"],
    ["voir «https://example.com/docs» ici", "https://example.com/docs"],
    ["More at https://example.com/docs… soon", "https://example.com/docs"],
  ])("ends a link at a typographic quote or ellipsis in %j", (line, text) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual([text]);
  });

  it.each([
    ["Edited /tmp/dir/a.ts—the handler", "/tmp/dir/a.ts—the", "/tmp/dir/a.ts"],
    ["Edited ./src/a.ts–then ran tests", "./src/a.ts–then", "./src/a.ts"],
    ["Failed at /tmp/dir/a.ts:12:5—see above", "/tmp/dir/a.ts:12:5—see", "/tmp/dir/a.ts:12:5"],
  ])("reads a path that runs into a dash in %j without the dash", (line, text, fallback) => {
    expect(extractTerminalLinks(line)).toMatchObject([
      { kind: "path", text, fallback: { text: fallback } },
    ]);
  });

  it("keeps a dash inside a file or folder name", () => {
    expect(
      extractTerminalLinks("open /tmp/draft—final.md and /tmp/a—b/c.ts").map((link) => [
        link.text,
        link.fallback,
      ]),
    ).toEqual([
      ["/tmp/draft—final.md", undefined],
      ["/tmp/a—b/c.ts", undefined],
    ]);
  });

  it.each([
    ["see ~/Docs/Theo’s/plan.md:3", "~/Docs/Theo’s/plan.md:3"],
    ["See “https://example.com/Theo’s-page” here", "https://example.com/Theo’s-page"],
    ["see docs/team’s-notes.md:3", "docs/team’s-notes.md:3"],
    ["team’s.sh: line 3: foo: command not found", "team’s.sh:3"],
    ["'team’s plan.md'  readme.md", "team’s plan.md"],
    ["'team’s notes/plan.md'", "team’s notes/plan.md"],
  ])("keeps a word-internal apostrophe in %j", (line, text) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual([text]);
  });

  it.each([
    ["docs/گزارش‌ها.md:3: TODO", "docs/گزارش‌ها.md:3"],
    ["می‌خواهم.sh: line 3: foo: command not found", "می‌خواهم.sh:3"],
    ["'گزارش‌ها نهایی.md'  readme.md", "گزارش‌ها نهایی.md"],
  ])("keeps a zero width non-joiner inside a word in %j", (line, text) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual([text]);
  });

  it.each([
    ["Theo's notes.md", `cat: "Theo's notes.md": No such file or directory`],
    ["Theo's docs/plan.md", `open "Theo's docs/plan.md"`],
  ])("finds the double-quoted path %j whose name has an apostrophe", (text, line) => {
    const start = line.indexOf(text);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start, end: start + text.length },
    ]);
  });

  it.each([
    ["'Report (1).pdf'  notes.md", ["Report (1).pdf"]],
    ["ls: cannot access 'notes [draft].md': No such file or directory", ["notes [draft].md"]],
    ['  File "my script (1).py", line 3, in <module>', ["my script (1).py:3"]],
    ['echo "see (src/a.ts:1:2)"', ["src/a.ts:1:2"]],
    ["'Project (1)/notes.md'", ["Project (1)/notes.md"]],
    ["cat: 'notes [draft]/plan.md': No such file or directory", ["notes [draft]/plan.md"]],
    ["'app (1).test.ts'  'types [draft].d.ts'", ["app (1).test.ts", "types [draft].d.ts"]],
  ])("keeps a bracketed copy suffix in the quoted name of %j", (line, texts) => {
    expect(extractTerminalLinks(line).map((link) => link.text)).toEqual(texts);
  });

  it.each([
    ["'Smith, John.pdf'  notes.md", [["Smith, John.pdf", []]]],
    ['  File "Launch plan, v2!.py", line 3, in <module>', [["Launch plan, v2!.py:3", []]]],
    ["'Q&A notes/file.md'", [["Q&A notes/file.md", ["notes/file.md"]]]],
    [
      'raise ValueError("Bad config, config/app.yaml:12 and src/a.ts")',
      [["Bad config, config/app.yaml:12 and src/a.ts", ["config/app.yaml:12", "src/a.ts"]]],
    ],
    ['sh -c "cd app && ./run.sh"', [["cd app && ./run.sh", ["./run.sh"]]]],
    [
      'echo "Bad config, a/b redis://host/0 src/a.ts"',
      [
        ["a/b", []],
        ["src/a.ts", []],
      ],
    ],
  ])(
    "keeps a comma, ampersand or exclamation mark in the quoted name of %j and offers the paths inside it",
    (line, links) => {
      expect(
        extractTerminalLinks(line).map((link) => [
          link.text,
          (link.inner ?? []).map((inner) => inner.text),
        ]),
      ).toEqual(links);
    },
  );

  it("finds no path in the tail of a scheme URL with an apostrophe", () => {
    expect(extractTerminalLinks("at s3://bucket/Theo’s/key")).toEqual([]);
  });

  it.each([
    ["https://example.com/wiki/Dune_(2021)", "https://example.com/wiki/Dune_(2021)"],
    ["[(https://example.com/docs).]", "https://example.com/docs"],
    ["(note: (./src/app.ts).)", "./src/app.ts"],
    ["[https://example.com/a)b(c).]", "https://example.com/a)b(c)"],
  ])("trims only unbalanced closing delimiters from %s", (raw, text) => {
    const line = `see ${raw}`;
    const start = line.indexOf(text);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: isTerminalUrl(text) ? "url" : "path", text, start, end: start + text.length },
    ]);
  });

  it.each([
    ["GET https://registry.npmjs.org/left-pad: 404", "https://registry.npmjs.org/left-pad"],
    ["see http://localhost:8080/a:b", "http://localhost:8080/a:b"],
  ])("drops only a colon that ends the URL in %s", (line, text) => {
    const start = line.indexOf(text);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "url", text, start, end: start + text.length },
    ]);
  });

  it.each([
    String.raw`C:\dev\ai-test\dir 1`,
    String.raw`C:\dev\ai-test\dir 1\test`,
    "C:\\",
    String.raw`\\server\my share\dir 1`,
    "/home/Jane Doe/project",
    String.raw`C:\dev\folder (draft)\name!`,
  ])("keeps the full PowerShell prompt path %s in one link", (path) => {
    expect(extractTerminalLinks(`PS ${path}> `)).toEqual([
      { kind: "path", text: path, start: 3, end: 3 + path.length },
    ]);
  });

  it("keeps links in a command separate from the PowerShell prompt path", () => {
    const path = String.raw`C:\dev\dir 1\test`;
    const prompt = `PS ${path}> `;
    const url = "https://example.com";
    expect(extractTerminalLinks(`${prompt}echo ${url}`)).toEqual([
      { kind: "path", text: path, start: 3, end: 3 + path.length },
      { kind: "url", text: url, start: prompt.length + 5, end: prompt.length + 5 + url.length },
    ]);
  });

  it("does not extend ordinary output paths through trailing prose", () => {
    const path = String.raw`C:\dev\project`;
    expect(extractTerminalLinks(`see ${path} for details`)).toEqual([
      { kind: "path", text: path, start: 4, end: 4 + path.length },
    ]);
  });

  it("classifies uppercase schemes as URLs", () => {
    expect(isTerminalUrl("HTTPS://example.com/docs")).toBe(true);
    expect(isTerminalUrl("Http://example.com")).toBe(true);
    expect(isTerminalUrl("src/components/main.ts")).toBe(false);
    expect(isTerminalUrl("httpsdocs/readme.md")).toBe(false);
  });

  it("finds URLs regardless of scheme casing", () => {
    expect(extractTerminalLinks("open HTTPS://example.com/docs")).toEqual([
      { kind: "url", text: "HTTPS://example.com/docs", start: 5, end: 29 },
    ]);
  });

  it("finds separate URLs in a Markdown label and destination", () => {
    const label = "https://example.com/?q[0]=1";
    const destination = "https://example.com/wiki/Foo_(bar)";
    const line = `[see ${label}](${destination})`;
    const destinationStart = 7 + label.length;
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "url", text: label, start: 5, end: 5 + label.length },
      { kind: "url", text: destination, start: destinationStart, end: line.length - 1 },
    ]);
  });

  it.each([
    ["    at main (", "file:///tmp/esm/boom.mjs:2:9", ")", "/tmp/esm/boom.mjs:2:9"],
    ["    at main (", "file:///tmp/esm/boom.mjs#v1:2:9", ")", "/tmp/esm/boom.mjs:2:9"],
    ["**", "file:///tmp/esm/boom.mjs:2:9", "**", "/tmp/esm/boom.mjs:2:9"],
    ["    at main (", "file:///c%3A/my%20app/boom.mjs:10:15", ")", "c:/my app/boom.mjs:10:15"],
  ])("opens the Node ESM stack frame %s%s%s at its location", (prefix, frame, suffix, target) => {
    const links = extractTerminalLinks(`${prefix}${frame}${suffix}`);
    expect(links).toEqual([
      { kind: "path", text: target, start: prefix.length, end: prefix.length + frame.length },
    ]);
    expect(resolvePathLinkTarget(links[0]?.text ?? "", "/repo")).toBe(target);
  });

  it.each([
    "file:///",
    "file:////server/share/a.mjs:1:2",
    "file:///a%00b.mjs:1",
    "file:///%2fetc/a:1",
  ])("does not link the unsafe file URL %s", (url) => {
    expect(extractTerminalLinks(`    at main (${url})`)).toEqual([]);
  });

  it("finds http urls and path tokens", () => {
    const line =
      "failed at https://example.com/docs and src/components/ThreadTerminalDrawer.tsx:42";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 10,
        end: 34,
      },
      {
        kind: "path",
        text: "src/components/ThreadTerminalDrawer.tsx:42",
        start: 39,
        end: 81,
      },
    ]);
  });

  it("trims trailing punctuation from links", () => {
    const line = "(https://example.com/docs), ./src/main.ts:12.";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "url",
        text: "https://example.com/docs",
        start: 1,
        end: 25,
      },
      {
        kind: "path",
        text: "./src/main.ts:12",
        start: 28,
        end: 44,
      },
    ]);
  });

  it("finds Windows absolute paths with forward slashes", () => {
    const line = "see C:/Users/someone/project/src/file.ts:42 for details";
    const path = "C:/Users/someone/project/src/file.ts:42";
    const start = line.indexOf(path);
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: path,
        start,
        end: start + path.length,
      },
    ]);
  });

  it("trims trailing punctuation from Windows forward-slash paths", () => {
    const line = "(C:/tmp/x.ts).";
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text: "C:/tmp/x.ts",
        start: 1,
        end: 12,
      },
    ]);
  });
});

describe("extractTerminalLinks edge cases", () => {
  it("drops the punctuation after a URL", () => {
    expect(extractTerminalLinks("GET https://example.test/items/foo:")).toEqual([
      { kind: "url", text: "https://example.test/items/foo", start: 4, end: 34 },
    ]);
  });

  it.each([
    ["./main.go:10:5: undefined: x", "./main.go:10:5"],
    ["/home/dev/app/src/main.c:10:5: error: expected ';'", "/home/dev/app/src/main.c:10:5"],
    ["C:\\dev\\app\\src\\main.c:10:5: error: expected ';'", "C:\\dev\\app\\src\\main.c:10:5"],
    ["wrote ./out/report.txt:", "./out/report.txt"],
  ])("drops the colon that ends a compiler diagnostic location in %s", (line, text) => {
    const start = line.indexOf(text);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start, end: start + text.length },
    ]);
  });

  it.each([
    String.raw`src\index.ts:12`,
    String.raw`.\src\index.ts:12:7`,
    String.raw`..\src\index.ts:12`,
    String.raw`C:\Users\Jane\project\index.ts:12`,
    String.raw`\\server\share\index.ts:12`,
  ])("finds Windows path %s", (text) => {
    const line = `error at ${text}: failed`;
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start: 9, end: 9 + text.length },
    ]);
  });

  it.each(['"', "'", "`"])("finds paths containing spaces enclosed in %s", (quote) => {
    const text = String.raw`C:\Users\Jane Doe\project\index.ts:12:7`;
    expect(extractTerminalLinks(`see ${quote}${text}${quote}.`)).toEqual([
      { kind: "path", text, start: 5, end: 5 + text.length },
    ]);
  });

  it.each([
    String.raw`src\my folder\index.ts`,
    "./my folder/index.ts",
    "/home/Jane Doe/index.ts",
    "/home/Jane Doe/file)",
    String.raw`\\server\my share\index.ts`,
  ])("keeps positions outside quotes on %s", (path) => {
    expect(extractTerminalLinks(`"${path}":12:7: error`)).toEqual([
      { kind: "path", text: `${path}:12:7`, start: 1, end: path.length + 7 },
    ]);
  });

  it("does not treat quoted prose as a path", () => {
    expect(extractTerminalLinks('error: "something went wrong"')).toEqual([]);
    expect(extractTerminalLinks('error: "something went wrong."')).toEqual([]);
  });

  it.each([
    ['"my file.ts":12:7', "my file.ts:12:7", 17],
    ["'my file.ts:12:7'", "my file.ts:12:7", 16],
    ["`my file.ts`", "my file.ts", 11],
    ['"mój plik.ts":12', "mój plik.ts:12", 16],
  ])("finds a quoted basename in %s", (line, text, end) => {
    expect(extractTerminalLinks(line)).toEqual([{ kind: "path", text, start: 1, end }]);
  });

  it("keeps quoted paths and URLs separate without duplicate partial paths", () => {
    const path = String.raw`C:\Jane Doe\index.ts:12`;
    const url = "https://example.com/docs";
    const line = `"${path}" ${url} src/index.ts`;
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text: path, start: 1, end: 1 + path.length },
      { kind: "url", text: url, start: path.length + 3, end: path.length + 3 + url.length },
      { kind: "path", text: "src/index.ts", start: line.length - 12, end: line.length },
    ]);
  });

  it.each([
    "src/żółć.ts:12:7",
    "żółć/main.ts:12",
    String.raw`żółć\main.ts:12`,
    "src/ściśle/plik.ts",
    "src/cafe\u0301.ts:12",
    "src/𐐀.ts:12",
    "src/app/[id]/page.tsx:3:10",
    "src/routes/(app)/+page.svelte:12:4",
    "src/routes/(app)/+page@.svelte:12:3",
    "src/contact@support.vue:12:3",
    String.raw`src\contact@support.ts:12:3`,
    "src/équipe@home.ts:12:3",
    "src/foo$contact@support.ts:12:3",
    "node_modules/.pnpm/react@18.3.1/node_modules/react/index.js:12:5",
    "app/routes/posts.$id.tsx:5",
  ])("keeps the complete relative path %s", (text) => {
    expect(extractTerminalLinks(`see ${text} for details`)).toEqual([
      { kind: "path", text, start: 4, end: 4 + text.length },
    ]);
  });

  it("keeps compiler parenthesized locations out of relative paths", () => {
    expect(extractTerminalLinks("error src/foo.ts(3,10): bad")).toEqual([
      { kind: "path", text: "src/foo.ts", start: 6, end: 16 },
    ]);
  });

  it("trims long runs of unbalanced closing brackets quickly", () => {
    const startedAt = performance.now();
    expect(extractTerminalLinks(`a/[${"]".repeat(20_000)}`)).toEqual([
      { kind: "path", text: "/[]", start: 1, end: 4 },
    ]);
    expect(performance.now() - startedAt).toBeLessThan(1_000);
  });

  it.each([
    " GET /api/trpc/post.list,user.me?batch=1&input=%7B%220%22%3A%7B%22json%22%3Anull%7D%7D 200 in 35ms",
    "GET /api?+debug 200",
    'Started GET "/posts?page=2" for ::1',
    "proxying api/trpc/post.list?batch=1 to the backend",
  ])("does not turn a logged request route into an editor link: %s", (line) => {
    expect(extractTerminalLinks(line)).toEqual([]);
  });

  it("keeps file and URL links before and after a logged request route", () => {
    const before = "src/server.ts:12";
    const after = "/app/bin/server:3:7";
    const url = "https://example.com/api/users?id=42";
    const line = `${before} GET /api/users?id=42 200 ${after} ${url}`;
    const afterStart = line.indexOf(after);
    const urlStart = line.indexOf(url);

    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text: before, start: 0, end: before.length },
      { kind: "path", text: after, start: afterStart, end: afterStart + after.length },
      { kind: "url", text: url, start: urlStart, end: urlStart + url.length },
    ]);
  });

  it("keeps a question mark inside a filesystem path", () => {
    const path = "/tmp/report?draft";
    expect(extractTerminalLinks(`wrote ${path}`)).toEqual([
      { kind: "path", text: path, start: 6, end: 6 + path.length },
    ]);
  });

  it.each([
    "connected to redis://127.0.0.1:6379/0",
    "connected to redis://host/0",
    "connected to postgres://localhost:5432/app",
    "uploaded s3://bucket/reports/today.csv",
    "+redis://localhost:6379/0",
    "-redis://localhost:6379/0",
    "git clone git@github.com:acme/widgets.git",
    "remote: git@gitlab.com:group/sub/project.git",
  ])("does not turn part of a non-web URL into an editor link: %s", (line) => {
    expect(extractTerminalLinks(line)).toEqual([]);
  });

  it("keeps file links beside a non-web URL", () => {
    const line = "src/db.ts:4 redis://localhost:6379/0 C:/app/src/db.ts:9";
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text: "src/db.ts:4", start: 0, end: 11 },
      { kind: "path", text: "C:/app/src/db.ts:9", start: 37, end: 55 },
    ]);
  });
});

describe("extractTerminalLinks closing delimiters and fallbacks", () => {
  it.each([
    ["[(https://example.com/path)]", "https://example.com/path", 2],
    ["[(https://example.com/wiki/Dune_(2021))]", "https://example.com/wiki/Dune_(2021)", 2],
    ["{[(/tmp/docs)]}", "/tmp/docs", 3],
  ])("trims mixed nested wrapper delimiters from %s", (raw, text, start) => {
    expect(extractTerminalLinks(raw)).toEqual([
      { kind: isTerminalUrl(text) ? "url" : "path", text, start, end: start + text.length },
    ]);
  });

  it.each([
    ["https://example.com/a(b)c)", "https://example.com/a(b)c"],
    ["https://example.com/(docs)", "https://example.com/(docs)"],
    ["https://example.com/wiki/Dune_(2021)", "https://example.com/wiki/Dune_(2021)"],
    ["https://example.com/docs)}])", "https://example.com/docs"],
    ["https://example.com/docs):", "https://example.com/docs"],
    ["https://example.com/docs.)", "https://example.com/docs"],
    ["/tmp/a[b]c]", "/tmp/a[b]c"],
    ["/tmp/docs)}])", "/tmp/docs"],
    ["/tmp/docs):", "/tmp/docs"],
    ["./src/index.ts:12.)", "./src/index.ts:12"],
    ["/(60)", "/(60)"],
    ["https://example.com/docs。", "https://example.com/docs"],
    ["/tmp/a.txt:12，然后", "/tmp/a.txt:12"],
    ["https://example.com/文档。", "https://example.com/文档。"],
  ])("trims only unbalanced closing delimiters from %s", (raw, text) => {
    expect(extractTerminalLinks(`see ${raw}`)).toEqual([
      { kind: isTerminalUrl(text) ? "url" : "path", text, start: 4, end: 4 + text.length },
    ]);
  });

  it.each([
    ["./src/a.js:1:function inner() {", "./src/a.js:1:function", "./src/a.js:1"],
    ["./src/a.js:4:1:function outer() {", "./src/a.js:4:1:function", "./src/a.js:4:1"],
    ["/app/top.rb:2:in `f': boom (RuntimeError)", "/app/top.rb:2:in", "/app/top.rb:2"],
    ["./data.csv:5:2024-01-01 ok", "./data.csv:5:2024-01-01", "./data.csv:5"],
    ["./src/a.js:7:process.exit(1)", "./src/a.js:7:process.exit(1)", "./src/a.js:7"],
    [
      "/var/lib/bluetooth/AA:BB:CC:11:22:DD",
      "/var/lib/bluetooth/AA:BB:CC:11:22:DD",
      "/var/lib/bluetooth/AA:BB:CC:11:22",
    ],
  ])("keeps %s whole and offers its location as the fallback", (line, text, fallback) => {
    expect(extractTerminalLinks(line)).toEqual([
      {
        kind: "path",
        text,
        start: 0,
        end: text.length,
        fallback: { text: fallback, end: fallback.length },
      },
    ]);
  });

  it("keeps the column of a location that no text follows", () => {
    expect(extractTerminalLinks("./main.c:10:5")).toEqual([
      { kind: "path", text: "./main.c:10:5", start: 0, end: 13 },
    ]);
  });

  it.each([
    [
      "/app/src/Program.cs(12,5): error CS1002: ; expected",
      "/app/src/Program.cs(12,5)",
      "/app/src/Program.cs:12:5",
    ],
    [
      String.raw`C:\app\UnitTest1.cs(12): error VSTEST1: Assert.True() Failure`,
      String.raw`C:\app\UnitTest1.cs(12)`,
      String.raw`C:\app\UnitTest1.cs:12`,
    ],
    [
      "#0 /var/www/html/index.php(110): handle()",
      "/var/www/html/index.php(110)",
      "/var/www/html/index.php:110",
    ],
  ])("offers the parenthesized location in %s as the fallback", (line, text, fallback) => {
    const start = line.indexOf(text);
    const end = start + text.length;
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start, end, fallback: { text: fallback, end } },
    ]);
  });

  it("rewrites an absolute TypeScript diagnostic location without a fallback", () => {
    expect(extractTerminalLinks("/app/src/foo.ts(3,10): error TS2304: Cannot find name")).toEqual([
      { kind: "path", text: "/app/src/foo.ts:3:10", start: 0, end: 21 },
    ]);
  });

  it.each([
    ['  File "/home/dev/app/x.py", line 12, in f', "/home/dev/app/x.py"],
    [String.raw`  File "C:\app\x.py", line 12, in <module>`, String.raw`C:\app\x.py`],
  ])("opens the quoted path at the line that follows it in %s", (line, path) => {
    const start = line.indexOf(path);
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text: `${path}:12`, start, end: start + path.length },
    ]);
  });

  it("keeps the position a quoted traceback path already carries", () => {
    expect(extractTerminalLinks('  File "/home/dev/app/x.py:5", line 12')).toEqual([
      { kind: "path", text: "/home/dev/app/x.py:5", start: 8, end: 28 },
    ]);
  });

  it.each([
    ["**https://example.com/docs**", "https://example.com/docs", 2],
    ["see **https://example.com/docs**.", "https://example.com/docs", 6],
    ["https://example.com/search?q=*", "https://example.com/search?q=*", 0],
    ["**https://example.com/files/***", "https://example.com/files/*", 2],
    ["(**https://example.com/docs**)", "https://example.com/docs", 3],
    ["**https://example.com/search?q=**)**", "https://example.com/search?q=**", 2],
  ])(
    "ends a URL before the Markdown emphasis marks around it, and only those, in %s",
    (line, text, start) => {
      expect(extractTerminalLinks(line)).toEqual([
        { kind: "url", text, start, end: start + text.length },
      ]);
    },
  );

  it.each([
    ["see **/etc/hosts** now", "/etc/hosts", 6],
    ["(**./src/main.ts:12:3**)", "./src/main.ts:12:3", 3],
    ["**~/notes/todo.md**.", "~/notes/todo.md", 2],
    ["ls ./src/** now", "./src/**", 3],
  ])("ends a path before the Markdown emphasis marks around it in %s", (line, text, start) => {
    expect(extractTerminalLinks(line)).toEqual([
      { kind: "path", text, start, end: start + text.length },
    ]);
  });

  it.each([
    ['grep -n "TODO" src/app.ts | grep -v "done"', ["src/app.ts"]],
    ["don't edit src/app.ts — it's generated", ["src/app.ts"]],
    [String.raw`{"msg":"Failed to load \"src/my app.ts:12:4\" from disk"}`, ["src/my app.ts:12:4"]],
    [
      String.raw`copy "..\my dir\" "\\server\my share\" "My Folder\child\"`,
      ["..\\my dir\\", "\\\\server\\my share\\", "My Folder\\child\\"],
    ],
    [`{"msg":"ENOENT: no such file, open '/tmp/my file.txt'"}`, ["/tmp/my file.txt"]],
    [`echo "it's 'src/my file.ts'"`, ["src/my file.ts"]],
    ["print(b'my dir/a.txt')", ["my dir/a.txt"]],
    ["'Program Files/x.txt's", ["Program Files/x.txt"]],
    [`echo '"' "/my folder/app.ts"`, ["/my folder/app.ts"]],
    [`end of a wrapped string" then "src/my file.ts"`, ["src/my file.ts"]],
  ])("pairs only the quotes that enclose a path in %s", (line, texts) => {
    expect(extractTerminalLinks(line).map((match) => match.text)).toEqual(texts);
  });
});

describe("collectWrappedTerminalLinkLine", () => {
  it("reconstructs a wrapped line from any physical row", () => {
    const firstSegment = "see https://example.com/a";
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
      createBufferLine("done"),
    ];

    const fromFirstRow = collectWrappedTerminalLinkLine(2, (index) => lines[index]);
    const fromWrappedRow = collectWrappedTerminalLinkLine(3, (index) => lines[index]);

    expect(fromFirstRow).toEqual({
      text: `${firstSegment}${secondSegment}`,
      segments: [
        {
          bufferLineNumber: 2,
          text: firstSegment,
          startIndex: 0,
          endIndex: firstSegment.length,
        },
        {
          bufferLineNumber: 3,
          text: secondSegment,
          startIndex: firstSegment.length,
          endIndex: firstSegment.length + secondSegment.length,
        },
      ],
    });
    expect(fromWrappedRow).toEqual(fromFirstRow);
  });

  it("returns a single trimmed segment for an unwrapped line", () => {
    const lines = [createBufferLine("plain text   "), createBufferLine("next")];
    expect(collectWrappedTerminalLinkLine(1, (index) => lines[index])).toEqual({
      text: "plain text",
      segments: [{ bufferLineNumber: 1, text: "plain text", startIndex: 0, endIndex: 10 }],
    });
  });

  it("bounds the walk to a window of rows around the anchor on very long wrapped lines", () => {
    const lines = Array.from({ length: 1_000 }, (_, index) =>
      createBufferLine(`r${String(index).padStart(3, "0")}`, index > 0),
    );
    let reads = 0;
    const wrappedLine = collectWrappedTerminalLinkLine(
      500,
      (index) => {
        reads += 1;
        return lines[index];
      },
      2,
    );

    expect(wrappedLine?.segments.map((segment) => segment.bufferLineNumber)).toEqual([
      498, 499, 500, 501, 502,
    ]);
    expect(wrappedLine?.text).toBe("r497r498r499r500r501");
    expect(reads).toBeLessThanOrEqual(10);
  });

  it("uses the default window when no limit is passed", () => {
    const lines = Array.from({ length: 1_000 }, (_, index) =>
      createBufferLine("x".repeat(4), index > 0),
    );
    const wrappedLine = collectWrappedTerminalLinkLine(500, (index) => lines[index]);
    expect(wrappedLine?.segments).toHaveLength(
      MAX_WRAPPED_TERMINAL_LINK_ROWS_AROUND_ANCHOR * 2 + 1,
    );
  });

  it("returns null for a missing anchor line", () => {
    expect(collectWrappedTerminalLinkLine(3, () => undefined)).toBeNull();
  });

  it("preserves trailing spaces on continued segments for downstream offsets", () => {
    const firstSegment = "prefix   ";
    const secondSegment = "https://example.com/path";
    const lines = [createBufferLine(firstSegment), createBufferLine(secondSegment, true)];

    const wrappedLine = collectWrappedTerminalLinkLine(2, (index) => lines[index]);

    expect(wrappedLine?.text).toBe(`${firstSegment}${secondSegment}`);
    expect(extractTerminalLinks(wrappedLine?.text ?? "")).toEqual([
      {
        kind: "url",
        text: secondSegment,
        start: firstSegment.length,
        end: firstSegment.length + secondSegment.length,
      },
    ]);
  });
});

describe("resolveWrappedTerminalLinkRange", () => {
  it("maps wrapped URL matches back to the correct buffer rows", () => {
    const prefix = "see ";
    const firstSegment = `${prefix}https://example.com/a`;
    const secondSegment = "/bc?x=1";
    const lines = [
      createBufferLine("prompt> "),
      createBufferLine(firstSegment),
      createBufferLine(secondSegment, true),
    ];
    const wrappedLine = collectWrappedTerminalLinkLine(2, (index) => lines[index]);
    if (!wrappedLine) {
      throw new Error("Expected wrapped terminal line to be present.");
    }

    const [match] = extractTerminalLinks(wrappedLine.text);
    expect(match).toEqual({
      kind: "url",
      text: "https://example.com/a/bc?x=1",
      start: prefix.length,
      end: firstSegment.length + secondSegment.length,
    });
    if (!match) {
      throw new Error("Expected wrapped URL match to be present.");
    }

    const range = resolveWrappedTerminalLinkRange(wrappedLine, match);

    expect(range).toEqual({
      start: { x: prefix.length + 1, y: 2 },
      end: { x: secondSegment.length, y: 3 },
    });
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 1)).toBe(false);
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 2)).toBe(true);
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 3)).toBe(true);
    expect(wrappedTerminalLinkRangeIntersectsBufferLine(range, 4)).toBe(false);
  });
});

describe("resolveWrappedTerminalLinkRange with cell widths", () => {
  const url = [..."https://a.io/x"];

  it("starts after CJK at the cell column, not the string offset", () => {
    expect(linkRange([createCellLine([wide("日"), wide("本"), " ", ...url])])).toEqual({
      text: "https://a.io/x",
      range: { start: { x: 6, y: 1 }, end: { x: 19, y: 1 } },
    });
  });

  it("counts a width-1 surrogate-pair emoji as one cell", () => {
    expect(linkRange([createCellLine([{ chars: "😀", width: 1 }, " ", ...url])]).range).toEqual({
      start: { x: 3, y: 1 },
      end: { x: 16, y: 1 },
    });
  });

  it("keeps combining marks in their base cell", () => {
    expect(linkRange([createCellLine(["e\u0301", " ", ...url])]).range).toEqual({
      start: { x: 3, y: 1 },
      end: { x: 16, y: 1 },
    });
  });

  it("ends a URL on the tail cell of its last wide character", () => {
    expect(linkRange([createCellLine([...url, wide("語")])])).toEqual({
      text: "https://a.io/x語",
      range: { start: { x: 1, y: 1 }, end: { x: 16, y: 1 } },
    });
  });

  it("does not split a link at the pad cell of a wide character moved to the next row", () => {
    const lines = [
      createCellLine([..."https://a.io/", ""]),
      createCellLine([wide("語"), ..."/x"], true),
    ];
    expect(linkRange(lines)).toEqual({
      text: "https://a.io/語/x",
      range: { start: { x: 1, y: 1 }, end: { x: 4, y: 2 } },
    });
  });

  it("keeps an empty last cell as a space when the next row starts narrow", () => {
    const lines = [createCellLine([..."ab", ""]), createCellLine(["c"], true)];
    expect(collectWrappedTerminalLinkLine(1, (index) => lines[index])?.text).toBe("ab c");
  });

  it("maps a wrapped URL across rows holding CJK", () => {
    const lines = [
      createCellLine([wide("日"), " ", ..."https://a.io"]),
      createCellLine(["/", wide("語"), "/"], true),
    ];
    expect(linkRange(lines, 2)).toEqual({
      text: "https://a.io/語/",
      range: { start: { x: 4, y: 1 }, end: { x: 4, y: 2 } },
    });
  });

  it("skips the cell map for ASCII rows", () => {
    const lines = [createCellLine([...url])];
    expect(collectWrappedTerminalLinkLine(1, (index) => lines[index])?.segments[0]?.cells).toBe(
      undefined,
    );
  });
});

describe("resolvePathLinkTarget", () => {
  it.each([
    ["src/main.ts", "/repo/src/main.ts"],
    ["/repo/src/main.ts", "/repo/src/main.ts"],
    [String.raw`C:\repo\src\main.ts`, String.raw`C:\repo\src\main.ts`],
    ["app/(auth)/page.tsx", "/repo/app/(auth)/page.tsx"],
  ])("preserves a TypeScript compiler location on %s", (path, target) => {
    const text = `${path}(42,7)`;
    const links = extractTerminalLinks(`${text}: error TS2322: Type mismatch`);
    expect(links).toEqual([{ kind: "path", text: `${path}:42:7`, start: 0, end: text.length }]);
    expect(resolvePathLinkTarget(links[0]?.text ?? "", "/repo")).toBe(`${target}:42:7`);
  });

  it.each([
    [String.raw`PS C:\dev\folder (42,7)> `, String.raw`C:\dev\folder (42,7)`],
    ["/tmp/report(42,7)", "/tmp/report(42,7)"],
    ["src/Program.cs(3,10): error CS1002: x", "/repo/src/Program.cs"],
  ])("preserves existing path targets in %s", (line, target) => {
    const [link] = extractTerminalLinks(line);
    expect(resolvePathLinkTarget(link?.text ?? "", "/repo")).toBe(target);
  });

  it("resolves a quoted terminal link against a Windows environment", () => {
    const [link] = extractTerminalLinks(String.raw`error at "src\my folder\index.ts":12:7`);
    expect(resolvePathLinkTarget(link?.text ?? "", String.raw`C:\Users\Jane Doe\project`)).toBe(
      String.raw`C:\Users\Jane Doe\project\src\my folder\index.ts:12:7`,
    );
  });

  it("keeps the line and column of a compiler diagnostic", () => {
    const [link] = extractTerminalLinks("/Users/julius/project/main.c:10:5: error: expected ';'");
    expect(resolvePathLinkTarget(link?.text ?? "", "/Users/julius/project")).toBe(
      "/Users/julius/project/main.c:10:5",
    );
  });

  it("expands a Windows home-relative path", () => {
    expect(
      resolvePathLinkTarget(String.raw`~\src\app.ts:3`, String.raw`C:\Users\jane\project`),
    ).toBe(String.raw`C:\Users\jane\src\app.ts:3`);
  });

  it.each([
    [String.raw`C:\Users\jane\project`, String.raw`C:\Users\jane\notes.md:3`],
    ["C:/Users/jane/project", String.raw`C:/Users/jane\notes.md:3`],
    [String.raw`C:\users\alice\project`, String.raw`C:\users\alice\notes.md:3`],
    ["C:/uSeRs/alice/project", String.raw`C:/uSeRs/alice\notes.md:3`],
  ])("expands ~/ against the Windows cwd %s", (cwd, expected) => {
    expect(resolvePathLinkTarget("~/notes.md:3", cwd)).toBe(expected);
  });

  it("finds a local path destination after a URL label", () => {
    expect(extractTerminalLinks("[https://example.com](./src/main.ts:12)")).toEqual([
      { kind: "url", text: "https://example.com", start: 1, end: 20 },
      { kind: "path", text: "./src/main.ts:12", start: 22, end: 38 },
    ]);
  });

  it("expands ~/ against /root when the server runs as root", () => {
    expect(resolvePathLinkTarget("~/notes.md:3", "/root/project")).toBe("/root/notes.md:3");
    expect(resolvePathLinkTarget("~/notes.md:3", "/root")).toBe("/root/notes.md:3");
    expect(resolvePathLinkTarget("~/notes.md:3", "/rootfs/project")).toBe("~/notes.md:3");
  });

  it("does not treat /Users/Shared as a home", () => {
    expect(resolvePathLinkTarget("~/x.ts:3", "/Users/Shared/proj")).toBe("~/x.ts:3");
    expect(resolvePathLinkTarget("~/x.ts:3", "/Users/alice/proj")).toBe("/Users/alice/x.ts:3");
  });

  it("stays case-sensitive for POSIX homes and leaves unknown homes alone", () => {
    for (const cwd of ["C:/work/project", "/Home/alice/project", "/users/alice/project"]) {
      expect(resolvePathLinkTarget("~/notes.md:3", cwd)).toBe("~/notes.md:3");
    }
  });

  it("resolves relative paths against cwd", () => {
    expect(
      resolvePathLinkTarget(
        "src/components/ThreadTerminalDrawer.tsx:42:7",
        "/Users/julius/project",
      ),
    ).toBe("/Users/julius/project/src/components/ThreadTerminalDrawer.tsx:42:7");
  });

  it("keeps absolute paths unchanged", () => {
    expect(
      resolvePathLinkTarget("/Users/julius/project/src/main.ts:12", "/Users/julius/project"),
    ).toBe("/Users/julius/project/src/main.ts:12");
  });

  it.each([
    {
      name: "a backslash-relative path against a Windows cwd",
      path: String.raw`src\index.ts:12:7`,
      cwd: String.raw`C:\Users\Jane Doe\project`,
      expected: String.raw`C:\Users\Jane Doe\project\src\index.ts:12:7`,
    },
    {
      name: "a forward-slash path against a forward-slash Windows cwd",
      path: "src/index.ts:12:7",
      cwd: "C:/Users/Jane Doe/project",
      expected: String.raw`C:/Users/Jane Doe/project\src\index.ts:12:7`,
    },
    {
      name: "a dot-relative path against a UNC cwd",
      path: String.raw`.\src\index.ts:12`,
      cwd: String.raw`\\server\share\project`,
      expected: String.raw`\\server\share\project\.\src\index.ts:12`,
    },
    {
      name: "a POSIX relative path against a POSIX cwd",
      path: "src/index.ts:12:7",
      cwd: "/Users/jane/project",
      expected: "/Users/jane/project/src/index.ts:12:7",
    },
  ])("resolves $name", ({ path, cwd, expected }) => {
    expect(resolvePathLinkTarget(path, cwd)).toBe(expected);
  });

  it("keeps Windows absolute paths with forward slashes unchanged", () => {
    expect(
      resolvePathLinkTarget("C:/Users/julius/project/src/main.ts:12", "C:\\Users\\julius\\project"),
    ).toBe("C:/Users/julius/project/src/main.ts:12");
  });
});

describe("isTerminalLinkActivation", () => {
  it("requires cmd on macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "MacIntel",
      ),
    ).toBe(false);
  });

  it("requires ctrl on non-macOS", () => {
    expect(
      isTerminalLinkActivation(
        {
          metaKey: false,
          ctrlKey: true,
        },
        "Win32",
      ),
    ).toBe(true);
    expect(
      isTerminalLinkActivation(
        {
          metaKey: true,
          ctrlKey: false,
        },
        "Linux",
      ),
    ).toBe(false);
  });
});

describe("createTerminalLinkModifierState", () => {
  it("starts new link decorations from the current modifier state", () => {
    const state = createTerminalLinkModifierState("MacIntel");
    expect(state.createDecorations()).toEqual({ pointerCursor: false, underline: false });
    state.update({ metaKey: true, ctrlKey: false });
    expect(state.createDecorations()).toEqual({ pointerCursor: true, underline: true });
    state.update({ metaKey: false, ctrlKey: true });
    expect(state.isActive()).toBe(false);
  });

  it("uses Ctrl as the link modifier outside macOS", () => {
    const state = createTerminalLinkModifierState("Win32");
    state.update({ metaKey: true, ctrlKey: false });
    expect(state.isActive()).toBe(false);
    state.update({ metaKey: false, ctrlKey: true });
    expect(state.isActive()).toBe(true);
  });

  it("updates the hovered link through its current decorations object", async () => {
    const state = createTerminalLinkModifierState("MacIntel");
    const link = { decorations: state.createDecorations() };
    state.hover(link);
    // Simulate xterm replacing decorations with its own object after hover.
    const proxy = { pointerCursor: false, underline: false };
    link.decorations = proxy;

    state.update({ metaKey: true, ctrlKey: false });
    expect(proxy).toEqual({ pointerCursor: true, underline: true });

    state.reset();
    expect(proxy).toEqual({ pointerCursor: false, underline: false });

    state.leave(link);
    state.update({ metaKey: true, ctrlKey: false });
    expect(proxy).toEqual({ pointerCursor: false, underline: false });
    await Promise.resolve();
  });

  it("syncs a link hovered with stale decorations once xterm installs its proxy", async () => {
    const state = createTerminalLinkModifierState("MacIntel");
    const link = { decorations: state.createDecorations() };
    state.update({ metaKey: true, ctrlKey: false });
    state.hover(link);
    const proxy = { pointerCursor: false, underline: false };
    link.decorations = proxy;
    await Promise.resolve();
    expect(proxy).toEqual({ pointerCursor: true, underline: true });
  });
});

describe("resolveTerminalHyperlinkTarget", () => {
  it.each([
    ["https://example.com/docs", { kind: "external", url: "https://example.com/docs" }],
    ["HTTP://example.com", { kind: "external", url: "http://example.com/" }],
    ["file:///repo/src/a.ts", { kind: "editor", path: "/repo/src/a.ts" }],
    ["file://my-laptop/repo/a%20b.ts", { kind: "editor", path: "/repo/a b.ts" }],
    ["file://localhost/repo/a.ts", { kind: "editor", path: "/repo/a.ts" }],
    ["file:///C:/repo/a.ts", { kind: "editor", path: "C:/repo/a.ts" }],
    // UNC is deliberately unsupported: the host is ignored like any other.
    ["file://server/share/a.ts", { kind: "editor", path: "/share/a.ts" }],
  ])("resolves %s", (uri, expected) => {
    expect(resolveTerminalHyperlinkTarget(uri)).toEqual(expected);
  });

  it.each([
    "mailto:someone@example.com",
    "ssh://host/path",
    "javascript:alert(1)",
    "file://host",
    "file:///bad%zz",
    "file:///a%00b",
    "not a url",
    "",
  ])("ignores %s", (uri) => {
    expect(resolveTerminalHyperlinkTarget(uri)).toBeNull();
  });
});
