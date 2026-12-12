import { scriptPunctuationAfterAscii } from "@piedpiper/shared/String";
import { isMacPlatform } from "./lib/utils";

export type TerminalLinkKind = "url" | "path";

export interface TerminalLinkMatch {
  kind: TerminalLinkKind;
  text: string;
  start: number;
  end: number;
  /**
   * `text` cut after its `:line:col` or after the `(line)` of a pdb frame, or with its closing
   * `(line,col)`, `:[line,col]` or `:line` and its number, each read as a position. Only the
   * filesystem can tell grep's `./a.js:1:function` or MSBuild's `/a.cs(1,2)` from a name that
   * holds those characters, so this stands in when `text` as a whole is not a file.
   */
  fallback?: { text: string; end: number };
  /**
   * The paths inside a quoted candidate whose first segment holds `,`, `&` or `!`. Only the
   * filesystem can tell the name `'Q&A notes/file.md'` from the sentence
   * `"Bad config, config/app.yaml:12"`, so the one under the pointer stands in when `text` is
   * not a file.
   */
  inner?: TerminalLinkMatch[];
}

export interface TerminalLinkBufferPosition {
  x: number;
  y: number;
}

export interface TerminalLinkBufferRange {
  start: TerminalLinkBufferPosition;
  end: TerminalLinkBufferPosition;
}

export interface TerminalBufferCellLike {
  getChars(): string;
  getWidth(): number;
}

export interface TerminalBufferLineLike {
  readonly isWrapped?: boolean;
  readonly length?: number;
  translateToString(trimRight?: boolean): string;
  getCell?(x: number): TerminalBufferCellLike | undefined;
}

// First and last cell (0-based) of each UTF-16 unit in a segment's text.
export interface WrappedTerminalLinkSegmentCells {
  starts: ReadonlyArray<number>;
  ends: ReadonlyArray<number>;
}

export interface WrappedTerminalLinkLineSegment {
  bufferLineNumber: number;
  text: string;
  startIndex: number;
  endIndex: number;
  // Absent when UTF-16 units and cells line up one to one.
  cells?: WrappedTerminalLinkSegmentCells;
}

export interface WrappedTerminalLinkLine {
  text: string;
  segments: ReadonlyArray<WrappedTerminalLinkLineSegment>;
}

const ASCII_ONLY_PATTERN = /^\p{ASCII}*$/u;
// Typographic quotes delimit links, except for ’ between letters or digits.
const LINK_CHAR = /(?:[^\s"'`<>“”‘’«»„‟‹›]|(?<=[\p{L}\p{N}])’(?=[\p{L}\p{N}]))/u.source;
const URL_PATTERN = new RegExp(String.raw`https?://${LINK_CHAR}+`, "giu");
// The default PowerShell prompt delimits its unquoted path with `PS ` and `>`.
const POWERSHELL_PROMPT_PATH_PATTERN = /^PS ((?:[A-Za-z]:[\\/]|\\\\|\/)[^>\r\n]*)>/u;
// The zero width (non-)joiner a word may hold between letters, as Persian `گزارش‌ها` does.
const JOINER = /(?<=[\p{L}\p{M}])[\u200C\u200D](?=[\p{L}\p{M}])/u.source;
// A bare path keeps ’ between letters or digits, as in `docs/team’s-notes.md`.
const BARE_CHAR = String.raw`(?:[\p{L}\p{M}\p{N}._$+@-]|(?<=[\p{L}\p{N}])’(?=[\p{L}\p{N}])|${JOINER})`;
// Bare paths start only at a segment boundary: hover detection runs this on
// every frame, so separator-free output must not be rescanned at every suffix.
// Parenthesized path segments need a following slash to distinguish compiler locations.
// A bare `name.ext` needs `:line:col`, a TS location, or a line-start Bash `: line N:` after it.
const FILE_PATH_PATTERN = new RegExp(
  String.raw`(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)${LINK_CHAR}+|(?<![\p{L}\p{M}\p{N}._$+@-]|[\p{L}\p{N}]’|${JOINER})${BARE_CHAR}+(?:(?:[\\/](?:${BARE_CHAR}|\[{1,2}[\p{L}\p{M}\p{N}._-]+\]{1,2}|\([\p{L}\p{M}\p{N}._-]+\)(?=[\\/]))+)+|\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=:\d+:\d|\(\d+,\d+\):\s+(?:error|warning) TS\d+:))(?:(?::\d+){1,2}|\(\d+,\d+\)(?=:\s+(?:error|warning) TS\d+:))?|^${BARE_CHAR}+\.\p{L}[\p{L}\p{M}\p{N}_-]*(?=: line \d+:)`,
  "gu",
);
// Between its quotes a path may hold spaces: a root or `dir/` and the rest, or a spaced `name.ext`.
// Its first segment keeps ' or ’ between letters or digits, as a bare path does, and `,&!` as in
// `'Smith, John.pdf'` or `'Q&A notes/file.md'`. A name or first folder may end in the `(1)` or
// `[draft]` that makes ls quote it, as in `'Project (1)/Report.pdf'`.
const QUOTED_CHAR = String.raw`(?:[\p{L}\p{M}\p{N}._ ,&!-]|(?<=[\p{L}\p{N}])['’](?=[\p{L}\p{N}])|${JOINER})`;
const QUOTED_SUFFIX = /(?:\([\p{L}\p{M}\p{N} _-]*\)|\[[\p{L}\p{M}\p{N} _-]*\])/u.source;
const QUOTED_PATH_CONTENT_PATTERN = new RegExp(
  String.raw`^(?:(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|${QUOTED_CHAR}+${QUOTED_SUFFIX}?[\\/])[^\r\n]*|${QUOTED_CHAR}+(?:${QUOTED_SUFFIX}(?:\.[\p{L}\p{M}\p{N}_-]+)*)?\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})$`,
  "u",
);
// A first segment with `,&!` may as well be prose, as in `"cd app && ./run.sh"`.
const QUOTED_PROSE_PATTERN = /^[^\\/]*[,&!]/u;
const POSITION_AFTER_QUOTE_PATTERN = /(?::\d+){0,2}/uy;
const LATIN_WORD_CHARACTER_PATTERN = /^[\p{Script=Latin}\p{N}]$/u;
// The prefix of a string literal, as in Python's `b'my dir/a.txt'`.
const STRING_PREFIX_PATTERN = /(?<![\p{L}\p{N}_])[bfru]{1,2}$/iu;
// The `:line` or `:line:col` that grep, ripgrep and Ruby backtraces follow with a colon and text.
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u;
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u;
// The `(line)` or `(line,col)` that MSBuild, MSVC and PHP stack frames put right after a file name.
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:,(\d+))?\)$/u;
// The `:[line]` or `:[line,col]` that Maven's compiler plugin puts there instead.
const BRACKETED_POSITION_PATTERN = /(?<![\\/]):\[(\d+)(?:,(\d+))?\]$/u;
// The `:line 29` that .NET stack frames put there; the candidate stops at the space, so the
// number is read from the text after it.
const LINE_WORD_PATTERN = /(?<![\\/]):line$/u;
const NUMBER_AFTER_LINE_WORD_PATTERN = /^ (\d+)\b/u;
// The `, line 12` that a Python traceback puts after the quoted file name, and the ` line: 12`
// that Gradle puts after `Build file '...'`.
const LINE_AFTER_QUOTE_PATTERN = /^(?:", line |' line: )(\d+)\b/u;
// The `: line 3` of bash, the ` on line 3` of PHP and the ` line 3` of Perl after a bare path.
const LINE_AFTER_PATH_PATTERN = /^(?::| on)? line (\d+)\b/u;
// The `(line)` that pdb follows with the function name, as in `/a.py(3)f()` or `/a.py(3)f()->None`;
// the candidate stops at the `>`.
const POSITION_BEFORE_FUNCTION_PATTERN = /^.+[^\\/]\(\d+\)(?=[\p{L}\p{M}\p{N}_]+\(\)-?$)/u;
// Prose runs an en or em dash into the next word, as in `/src/a.ts—the handler`; only the
// filesystem can tell that from a name such as `draft—final.md`.
const FILE_BEFORE_DASH_PATTERN = /^(.+?(?:\.[\p{L}\p{N}_-]+|:\d+(?::\d+)?))[\u2013\u2014][^\\/]*$/u;
// A trailing colon goes too: compilers end `file:line:col:` with one, and logs `GET <url>: 404`.
const TRAILING_PUNCTUATION_PATTERN = /(?<![.,;:!?…])[.,;:!?…]+$/;
// A question mark is legal in filenames; only exclude query-bearing request targets.
const REQUEST_ROUTE_PATTERN =
  /(?:^|[\s"'`])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|proxying)\s+["'`]?(?:\/|[A-Za-z0-9_-]+\/)[^\s?]*\?\S*/g;
// The tail of `redis://host/0` or `file:///a.mjs` is not a path. One-letter schemes stay drives,
// a diff's `+` or `-` may lead, and the lookbehind keeps runs from being rescanned at every suffix.
const SCHEME_URL_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z\d+.-])[+-]?[A-Za-z][A-Za-z\d+.-]+:\/\/${LINK_CHAR}+`,
  "gu",
);
// Nor is the tail of an SCP-style Git remote such as `git@github.com:acme/widgets.git`. Only a
// path wholly inside the tail is dropped, so `src/contact@support.vue:12:3` keeps its link.
const SCP_REMOTE_PATTERN = /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/gu;

// A local file URL, as in a Node ESM stack frame; `file:////server` and `file://host/` are not.
const LOCAL_FILE_URL_PATTERN = /^file:\/\/(?:localhost)?\/(?![\\/])/iu;
const FILE_URL_POSITION_PATTERN = /:(\d+)(?::(\d+))?$/u;

const OPENER_BY_CLOSER = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);
const OPENERS = new Set(OPENER_BY_CLOSER.values());

function trimClosingDelimiters(rawValue: string, emphasis: string): string {
  // A URL or path that is ASCII up to a full-width mark ends there, as the chat renderer ends it.
  const stop = scriptPunctuationAfterAscii(rawValue);
  const value = stop > 0 ? rawValue.slice(0, stop) : rawValue;
  const unpunctuated = value.replace(TRAILING_PUNCTUATION_PATTERN, "");
  // Only the marks that close `**https://example.com**` go; `https://example.com/?q=*` keeps its own.
  const closesEmphasis = emphasis.length > 0 && unpunctuated.endsWith(emphasis);
  const output = closesEmphasis
    ? unpunctuated.slice(0, -emphasis.length).replace(TRAILING_PUNCTUATION_PATTERN, "")
    : unpunctuated;
  if (output.length === 0) return output;
  // A closer with no opener before it belongs to a wrapper, so `a)b(c)` keeps its balanced `(c)`.
  const depth = new Map<string, number>();
  const unmatched = new Set<number>();
  for (let index = 0; index < output.length; index += 1) {
    const char = output.charAt(index);
    const open = OPENER_BY_CLOSER.get(char);
    if (open === undefined) {
      if (OPENERS.has(char)) depth.set(char, (depth.get(char) ?? 0) + 1);
    } else if ((depth.get(open) ?? 0) > 0) depth.set(open, (depth.get(open) ?? 0) - 1);
    else unmatched.add(index);
  }
  let end = output.length;
  // Walk the suffix so mixed wrappers such as `[(url)]` peel from the outside in. Peeling a
  // closer can expose sentence punctuation, as in `(see (https://example.com/docs).)`.
  while (
    end > 0 &&
    (unmatched.has(end - 1) || TRAILING_PUNCTUATION_PATTERN.test(output.charAt(end - 1)))
  ) {
    end -= 1;
  }
  const peeled = output.slice(0, end);
  // It can also expose the closing marks, as in `(**https://example.com**)`, if none went yet.
  return !closesEmphasis && end < output.length && emphasis.length > 0 && peeled.endsWith(emphasis)
    ? trimClosingDelimiters(peeled.slice(0, -emphasis.length), "")
    : peeled;
}

// The marks that open `**see (https://example.com)**` and are still open at the URL. A run opens
// only after a space or opening bracket, as in Markdown, so `src/*.ts` and `2*3` do not; a run
// after text closes the open run of the same length. Code spans hold no emphasis.
function openingEmphasisBefore(line: string, start: number): string {
  const text = line.slice(0, start).replace(/`[^`]*`/gu, (span) => " ".repeat(span.length));
  // A backtick left open before the link and closed after it puts the link in a code span.
  if (text.includes("`") && line.indexOf("`", start) !== -1) return "";
  const open: string[] = [];
  for (const run of text.matchAll(/\*+/gu)) {
    const before = text.charAt(run.index - 1);
    const after = text.charAt(run.index + run[0].length);
    if (/^[\s([{]?$/u.test(before)) {
      if (after !== "" && !/\s/u.test(after)) open.push(run[0]);
    } else if (open.at(-1) === run[0]) open.pop();
  }
  return open.at(-1) ?? "";
}

function toPosition(_: string, row: string, column?: string): string {
  return column === undefined ? `:${row}` : `:${row}:${column}`;
}

function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  return a.start < b.end && b.start < a.end;
}

function isBlank(character: string): boolean {
  return character.trim() === "";
}

type LinkCandidate = Pick<RegExpExecArray, 0 | "index" | "groups">;

// Pairs quotes the way a reader does, so the quote that closes `"done"` cannot open a path. A
// quote with a space only after it closes, one with a space only before it opens, and an
// apostrophe inside a word opens nothing. `\"` pairs with `\"`, as inside a JSON string, and
// also closes a plain quote: the last separator of `"C:\My Folder\"`.
function* quotedPathCandidates(line: string): Generator<LinkCandidate> {
  const openers = new Map<string, { index: number; escaped: boolean }>();
  for (const { 0: quote, index } of line.matchAll(/["'`]/gu)) {
    let runStart = index;
    while (line.charAt(runStart - 1) === "\\") runStart -= 1;
    const escaped = (index - runStart) % 2 === 1;
    const before = line.charAt((escaped ? runStart : index) - 1);
    const after = line.charAt(index + 1);
    const opener = openers.get(quote);
    openers.delete(quote);

    if (opener && (escaped || !opener.escaped) && (!isBlank(before) || isBlank(after))) {
      const path = line.slice(opener.index + 1, escaped && opener.escaped ? index - 1 : index);
      if (!QUOTED_PATH_CONTENT_PATTERN.test(path)) continue;
      POSITION_AFTER_QUOTE_PATTERN.lastIndex = index + 1;
      const position = opener.escaped ? "" : (POSITION_AFTER_QUOTE_PATTERN.exec(line)?.[0] ?? "");
      yield { 0: quote + path + quote + position, index: opener.index, groups: { path, position } };
      continue;
    }

    const isApostrophe =
      quote === "'" &&
      LATIN_WORD_CHARACTER_PATTERN.test(before) &&
      LATIN_WORD_CHARACTER_PATTERN.test(after) &&
      !STRING_PREFIX_PATTERN.test(line.slice(Math.max(0, runStart - 3), runStart));
    if (!isApostrophe && (!isBlank(after) || isBlank(before)))
      openers.set(quote, { index, escaped });
  }
}

// Blanks the `](` that ends a Markdown label so a URL in the label stops there. Same length, so
// match offsets still index `line`; a `[` inside a URL (`?q[0]=1`) does not open a label.
function separateMarkdownLinkDestinations(line: string): string {
  if (!line.includes("](")) return line;
  const labelOpeners: boolean[] = [];
  let inUrl = false;
  return line.replace(/\\[\\[\]]|\[|\]\(?|(?:https?|file):\/\/|[\s"'`<>]+/giu, (token) => {
    if (token === "[") {
      labelOpeners.push(!inUrl);
    } else if (token.startsWith("]")) {
      if (labelOpeners.pop() && token === "](") {
        inUrl = false;
        return "  ";
      }
    } else if (!token.startsWith("\\")) {
      inUrl = token.includes("://");
    }
    return token;
  });
}

// A `file://` URL found by SCHEME_URL_PATTERN becomes a path link to its decoded filesystem path,
// keeping a trailing `:line:col` (also read from after a `#fragment`) for the editor.
function fileUrlMatch(line: string, raw: string, start: number): TerminalLinkMatch | null {
  if (!LOCAL_FILE_URL_PATTERN.test(raw)) return null;
  let emphasisStart = start;
  while (line.charAt(emphasisStart - 1) === "*") emphasisStart -= 1;
  const trimmed = trimClosingDelimiters(raw, line.slice(emphasisStart, start));
  try {
    const url = new URL(trimmed);
    const position = FILE_URL_POSITION_PATTERN.exec(url.pathname + url.search + url.hash);
    const encoded = url.pathname.slice(0, position?.index);
    if (encoded === "/" || /%00|^\/(?:\/|%2f|%5c)/iu.test(encoded)) return null;
    const decoded = decodeURIComponent(encoded);
    if (decoded.includes("\0")) return null;
    const path = /^\/[A-Za-z]:(?:\/|$)/.test(decoded) ? decoded.slice(1) : decoded;
    const suffix = position ? `:${position[1]}${position[2] ? `:${position[2]}` : ""}` : "";
    return { kind: "path", text: path + suffix, start, end: start + trimmed.length };
  } catch {
    return null;
  }
}

function collectMatches(
  line: string,
  kind: TerminalLinkKind,
  candidates: Iterable<LinkCandidate>,
  existing: TerminalLinkMatch[],
): TerminalLinkMatch[] {
  const matches: TerminalLinkMatch[] = [];

  for (const rawMatch of candidates) {
    const quotedPath = rawMatch.groups?.path;
    const raw =
      quotedPath === undefined ? rawMatch[0] : quotedPath + (rawMatch.groups?.position ?? "");
    const start = rawMatch.index + (quotedPath === undefined ? 0 : 1);
    if (start < 0 || raw.length === 0) continue;

    let emphasisStart = start;
    while (line.charAt(emphasisStart - 1) === "*") emphasisStart -= 1;
    const emphasis = line.slice(emphasisStart, start);
    const trimmed =
      quotedPath === undefined
        ? trimClosingDelimiters(
            raw,
            emphasis || (raw.includes("*") ? openingEmphasisBefore(line, start) : ""),
          )
        : raw;
    if (trimmed.length === 0) continue;
    if (kind === "path" && isTerminalUrl(trimmed)) continue;

    const cut =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_TEXT_PATTERN.exec(trimmed)?.[0]
        : undefined;
    // What follows `main.c:10` in `main.c:10:5` is its column, not text.
    const fallback =
      (kind === "path" && quotedPath === undefined
        ? FILE_BEFORE_DASH_PATTERN.exec(trimmed)?.[1]
        : undefined) ??
      (cut !== undefined && !POSITIONS_ONLY_PATTERN.test(trimmed.slice(cut.length))
        ? cut
        : undefined);
    const text =
      kind === "path" && /^:\s+(?:error|warning) TS\d+:/u.test(line.slice(start + trimmed.length))
        ? trimmed.replace(/\((\d+),(\d+)\)$/, ":$1:$2")
        : trimmed;
    const located =
      kind === "path" && quotedPath === undefined
        ? text
            .replace(PARENTHESIZED_POSITION_PATTERN, toPosition)
            .replace(BRACKETED_POSITION_PATTERN, toPosition)
            .replace(LINE_WORD_PATTERN, (word) => {
              const row = NUMBER_AFTER_LINE_WORD_PATTERN.exec(line.slice(start + trimmed.length));
              return row ? `:${row[1]}` : word;
            })
        : text;
    const frame =
      kind === "path" && quotedPath === undefined
        ? POSITION_BEFORE_FUNCTION_PATTERN.exec(text)?.[0]
        : undefined;
    const lineAfterPath =
      kind === "path" && !/:\d+(?:-\d+)?$/u.test(trimmed)
        ? (quotedPath !== undefined ? LINE_AFTER_QUOTE_PATTERN : LINE_AFTER_PATH_PATTERN).exec(
            line.slice(start + trimmed.length),
          )?.[1]
        : undefined;
    const candidate: TerminalLinkMatch = {
      kind,
      text: lineAfterPath === undefined ? text : `${text}:${lineAfterPath}`,
      start,
      // A position outside quotes spans the closing quote in the terminal buffer.
      end: start + trimmed.length + (rawMatch.groups?.position ? 1 : 0),
      ...(fallback !== undefined
        ? { fallback: { text: fallback, end: start + fallback.length } }
        : located !== text
          ? { fallback: { text: located, end: start + trimmed.length } }
          : frame !== undefined
            ? {
                fallback: {
                  text: frame.replace(PARENTHESIZED_POSITION_PATTERN, toPosition),
                  end: start + frame.length,
                },
              }
            : {}),
    };

    const collides = [...existing, ...matches].some((other) => overlaps(candidate, other));
    if (collides) continue;

    matches.push(candidate);
  }

  return matches;
}

// Ends a path at the `](` that closes a Markdown label opened before it, which `separated` (the
// same span of the line with label ends blanked) marks. Brackets opened within the path, as in
// `foo[bar](baz).ts`, and a `]` no label opened are part of its name.
function endAtMarkdownLabel(path: string, separated: string): string {
  let depth = 0;
  for (const { 0: bracket, index } of path.matchAll(/[[\]]/gu)) {
    depth += bracket === "[" ? 1 : -1;
    if (depth < 0 && separated.startsWith("  ", index)) return path.slice(0, index);
  }
  return path;
}

// A folder whose name has a space would end at it, so an unquoted path under the terminal's own
// folder is read from that folder on. Each match starts where a bare path could and runs to the
// next space, as other paths do.
function* spacedFolderCandidates(line: string, separatedLine: string, folder: string) {
  // Windows tools may print the folder with either separator, as in `C:/My App` for `C:\My App`.
  const separatorsAsEither = folder
    .replace(/[\\/]+$/u, "")
    .split(/[\\/]/u)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("[\\\\/]");
  for (const { 0: root, index } of line.matchAll(new RegExp(separatorsAsEither, "gu"))) {
    if (/[^\s"'`<>(=:[{*]/u.test(line.charAt(index - 1))) continue;
    const start = index + root.length;
    const tail = /^(?:[\\/][^\s"'`<>]*)?/u.exec(line.slice(start))?.[0] ?? "";
    const unlabelled = endAtMarkdownLabel(tail, separatedLine.slice(start, start + tail.length));
    // A path that is ASCII up to a full-width mark ends there, as other paths do; the folder's
    // space is ASCII too, and a mark in the folder's own name stays.
    const stop = scriptPunctuationAfterAscii((root + unlabelled).replaceAll(" ", "_"));
    const rest = stop > root.length ? unlabelled.slice(0, stop - root.length) : unlabelled;
    const after = line.slice(start + rest.length);
    // `/my app2` and `/my app.bak` are other folders; `/my app.` ends a sentence.
    if (rest === "" && !/^(?:$|[\s"'`<>)\]}*]|[:,.;](?:$|\s))/u.test(after)) continue;
    yield { 0: root + rest, index };
  }
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

export function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || isWindowsAbsolutePath(value);
}

export function isWindowsPathStyle(value: string): boolean {
  return isWindowsAbsolutePath(value) || /[A-Za-z]:\\/.test(value);
}

export function joinPath(base: string, next: string, separator: "/" | "\\"): string {
  const cleanBase = base.replace(/[\\/]+$/, "");
  if (separator === "\\") {
    return `${cleanBase}\\${next.replaceAll("/", "\\")}`;
  }
  return `${cleanBase}/${next.replace(/^\/+/, "")}`;
}

function inferHomeFromCwd(cwd: string): string | undefined {
  const posixUser = cwd.match(/^\/Users\/([^/]+)/);
  if (posixUser?.[1]) {
    // macOS's shared folder belongs to nobody, so the server expands ~ for such a cwd.
    return posixUser[1] === "Shared" ? undefined : `/Users/${posixUser[1]}`;
  }

  const posixHome = cwd.match(/^\/home\/([^/]+)/);
  if (posixHome?.[1]) {
    return `/home/${posixHome[1]}`;
  }

  if (cwd === "/root" || cwd.startsWith("/root/")) {
    return "/root";
  }

  const windowsUser = cwd.match(/^([A-Za-z]:[\\/]Users[\\/][^\\/]+)/i);
  if (windowsUser?.[1]) {
    return windowsUser[1];
  }

  return undefined;
}

function splitPathAndPosition(value: string): {
  path: string;
  line: string | undefined;
  column: string | undefined;
} {
  let path = value;
  let column: string | undefined;
  let line: string | undefined;

  const columnMatch = path.match(/:(\d+)$/);
  if (!columnMatch?.[1]) {
    return { path, line: undefined, column: undefined };
  }

  column = columnMatch[1];
  path = path.slice(0, -columnMatch[0].length);

  const lineMatch = path.match(/:(\d+)$/);
  if (lineMatch?.[1]) {
    line = lineMatch[1];
    path = path.slice(0, -lineMatch[0].length);
  } else {
    line = column;
    column = undefined;
  }

  return { path, line, column };
}

export function extractTerminalLinks(line: string, folder?: string): TerminalLinkMatch[] {
  const separatedLine = separateMarkdownLinkDestinations(line);
  const schemes = [...separatedLine.matchAll(SCHEME_URL_PATTERN)];
  const nonPathRanges = Array.from(
    [...line.matchAll(REQUEST_ROUTE_PATTERN), ...schemes],
    (match) => ({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }),
  );
  const remoteTails = Array.from(line.matchAll(SCP_REMOTE_PATTERN), (match) => ({
    start: (match.index ?? 0) + match[0].indexOf(":") + 1,
    end: (match.index ?? 0) + match[0].length,
  }));
  const promptPath = POWERSHELL_PROMPT_PATH_PATTERN.exec(line)?.[1];
  const promptMatches: TerminalLinkMatch[] = promptPath
    ? [{ kind: "path", text: promptPath, start: 3, end: 3 + promptPath.length }]
    : [];
  const fileMatches = schemes.flatMap((match) => {
    const fileMatch = fileUrlMatch(line, match[0], match.index ?? 0);
    return fileMatch && !promptMatches.some((prompt) => overlaps(fileMatch, prompt))
      ? [fileMatch]
      : [];
  });
  const urlMatches = collectMatches(
    line,
    "url",
    separatedLine.matchAll(URL_PATTERN),
    promptMatches,
  );
  const isPath = (match: TerminalLinkMatch) =>
    !nonPathRanges.some((range) => overlaps(match, range)) &&
    !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end);
  const isProse = (match: TerminalLinkMatch) => QUOTED_PROSE_PATTERN.test(match.text);
  // Prose that cannot be a path leaves the paths inside it to link on their own.
  const quotedMatches = collectMatches(line, "path", quotedPathCandidates(line), [
    ...promptMatches,
    ...urlMatches,
  ]).filter((match) => !isProse(match) || isPath(match));
  const folderMatches =
    folder !== undefined && /\s/u.test(folder)
      ? collectMatches(line, "path", spacedFolderCandidates(line, separatedLine, folder), [
          ...promptMatches,
          ...urlMatches,
        ])
      : [];
  const bareMatches = collectMatches(line, "path", separatedLine.matchAll(FILE_PATH_PATTERN), [
    ...promptMatches,
    ...urlMatches,
    ...folderMatches,
  ]);
  const unquotedMatches: TerminalLinkMatch[] = [];
  for (const match of [...folderMatches, ...bareMatches]) {
    const quoted = quotedMatches.find((other) => overlaps(match, other));
    if (!quoted) unquotedMatches.push(match);
    else if (isProse(quoted) && isPath(match)) (quoted.inner ??= []).push(match);
  }
  return [...promptMatches, ...urlMatches, ...quotedMatches, ...unquotedMatches]
    .filter(
      (match) =>
        (match.kind === "url" && !fileMatches.some((file) => overlaps(match, file))) ||
        isPath(match),
    )
    .concat(fileMatches)
    .toSorted((a, b) => a.start - b.start);
}

export function isTerminalUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

export const MAX_WRAPPED_TERMINAL_LINK_ROWS_AROUND_ANCHOR = 32;

// A wide character wrapped early leaves an empty last cell that translates to a link-splitting space.
function endsInWideCharacterPad(
  line: TerminalBufferLineLike,
  nextLine: TerminalBufferLineLike,
): boolean {
  if (line.length === undefined || nextLine.getCell?.(0)?.getWidth() !== 2) return false;
  const lastCell = line.getCell?.(line.length - 1);
  return lastCell?.getWidth() === 1 && lastCell.getChars() === "";
}

function mapSegmentCells(
  line: TerminalBufferLineLike,
  text: string,
): WrappedTerminalLinkSegmentCells | undefined {
  if (!line.getCell || ASCII_ONLY_PATTERN.test(text)) return undefined;
  const starts: number[] = [];
  const ends: number[] = [];
  let column = 0;
  while (starts.length < text.length) {
    const cell = line.getCell(column);
    if (!cell) break;
    const width = cell.getWidth();
    // Width 0 is the tail of the wide character before it, which translateToString also skips.
    if (width > 0) {
      // An empty cell translates to one space; a combined cell holds several units.
      const unitCount = Math.max(cell.getChars().length, 1);
      for (let unit = 0; unit < unitCount; unit += 1) {
        starts.push(column);
        ends.push(column + width - 1);
      }
    }
    column += Math.max(width, 1);
  }
  return { starts, ends };
}

// Joins a soft-wrapped logical line (xterm marks continuation rows with isWrapped) so links
// spanning rows are extracted whole; bufferLineNumber is 1-based like xterm's link provider.
export function collectWrappedTerminalLinkLine(
  bufferLineNumber: number,
  getLine: (bufferLineIndex: number) => TerminalBufferLineLike | null | undefined,
  maxRowsAroundAnchor = MAX_WRAPPED_TERMINAL_LINK_ROWS_AROUND_ANCHOR,
): WrappedTerminalLinkLine | null {
  const anchorLine = getLine(bufferLineNumber - 1);
  if (!anchorLine) return null;

  // Bound the walk so hovering a huge soft-wrapped line doesn't rescan the whole scrollback.
  const minBufferLineNumber = Math.max(1, bufferLineNumber - maxRowsAroundAnchor);
  const maxBufferLineNumber = bufferLineNumber + maxRowsAroundAnchor;

  let startBufferLineNumber = bufferLineNumber;
  let startLine = anchorLine;
  while (startBufferLineNumber > minBufferLineNumber && startLine.isWrapped) {
    const previousLine = getLine(startBufferLineNumber - 2);
    if (!previousLine) break;
    startBufferLineNumber -= 1;
    startLine = previousLine;
  }

  const segments: WrappedTerminalLinkLineSegment[] = [];
  let nextStartIndex = 0;
  let currentBufferLineNumber = startBufferLineNumber;
  let currentLine: TerminalBufferLineLike | null | undefined = startLine;

  while (currentLine) {
    const nextLine =
      currentBufferLineNumber < maxBufferLineNumber ? getLine(currentBufferLineNumber) : undefined;
    const hasWrappedContinuation = nextLine?.isWrapped === true;
    // Only the final row is right-trimmed; inner padding keeps offsets aligned with columns.
    const translated = currentLine.translateToString(!hasWrappedContinuation);
    const text =
      hasWrappedContinuation && endsInWideCharacterPad(currentLine, nextLine)
        ? translated.slice(0, -1)
        : translated;
    const cells = mapSegmentCells(currentLine, text);

    segments.push({
      bufferLineNumber: currentBufferLineNumber,
      text,
      startIndex: nextStartIndex,
      endIndex: nextStartIndex + text.length,
      ...(cells ? { cells } : {}),
    });
    nextStartIndex += text.length;

    if (!hasWrappedContinuation) break;
    currentBufferLineNumber += 1;
    currentLine = nextLine;
  }

  return {
    text: segments.map((segment) => segment.text).join(""),
    segments,
  };
}

function resolveCharacterPosition(
  segments: ReadonlyArray<WrappedTerminalLinkLineSegment>,
  characterIndex: number,
  edge: "starts" | "ends",
): TerminalLinkBufferPosition {
  for (const segment of segments) {
    if (characterIndex < segment.endIndex) {
      const offset = characterIndex - segment.startIndex;
      return {
        x: (segment.cells?.[edge][offset] ?? offset) + 1,
        y: segment.bufferLineNumber,
      };
    }
  }

  const lastSegment = segments[segments.length - 1];
  return {
    x: Math.max((lastSegment?.cells?.ends.at(-1) ?? (lastSegment?.text.length ?? 0) - 1) + 1, 1),
    y: lastSegment?.bufferLineNumber ?? 1,
  };
}

export function resolveWrappedTerminalLinkRange(
  wrappedLine: WrappedTerminalLinkLine,
  match: Pick<TerminalLinkMatch, "start" | "end">,
): TerminalLinkBufferRange {
  return {
    start: resolveCharacterPosition(wrappedLine.segments, match.start, "starts"),
    end: resolveCharacterPosition(wrappedLine.segments, match.end - 1, "ends"),
  };
}

export function wrappedTerminalLinkRangeIntersectsBufferLine(
  range: TerminalLinkBufferRange,
  bufferLineNumber: number,
): boolean {
  return range.start.y <= bufferLineNumber && bufferLineNumber <= range.end.y;
}

export function isTerminalLinkActivation(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
): boolean {
  if (platform.length === 0) return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export type TerminalHyperlinkTarget =
  | { kind: "external"; url: string }
  | { kind: "editor"; path: string };

// Target of an OSC 8 hyperlink. `ls --hyperlink` names the local machine as the file URL's host, so
// the host is always ignored; a UNC link (file://server/share/x) is not supported and opens /share/x.
export function resolveTerminalHyperlinkTarget(uri: string): TerminalHyperlinkTarget | null {
  try {
    const url = new URL(uri);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return { kind: "external", url: url.href };
    }
    if (url.protocol !== "file:" || url.pathname === "/") return null;
    const decoded = decodeURIComponent(url.pathname);
    if (decoded.includes("\0")) return null;
    return {
      kind: "editor",
      path: /^\/[A-Za-z]:(?:\/|$)/.test(decoded) ? decoded.slice(1) : decoded,
    };
  } catch {
    return null;
  }
}

export function resolvePathLinkTarget(rawPath: string, cwd: string): string {
  const { path, line, column } = splitPathAndPosition(rawPath);

  let resolvedPath = path;
  if (path.startsWith("~/") || (isWindowsPathStyle(cwd) && path.startsWith("~\\"))) {
    const home = inferHomeFromCwd(cwd);
    if (home) {
      const separator: "/" | "\\" = isWindowsPathStyle(home) ? "\\" : "/";
      resolvedPath = joinPath(home, path.slice(2), separator);
    }
  } else if (!isAbsolutePath(path)) {
    const separator: "/" | "\\" = isWindowsPathStyle(cwd) ? "\\" : "/";
    resolvedPath = joinPath(cwd, path, separator);
  }

  if (!line) return resolvedPath;
  return `${resolvedPath}:${line}${column ? `:${column}` : ""}`;
}

export interface TerminalLinkDecorationsLike {
  pointerCursor: boolean;
  underline: boolean;
}

export interface TerminalLinkWithDecorations {
  decorations?: TerminalLinkDecorationsLike;
}

export interface TerminalLinkModifierState {
  isActive(): boolean;
  createDecorations(): TerminalLinkDecorationsLike;
  hover(link: TerminalLinkWithDecorations): void;
  leave(link: TerminalLinkWithDecorations): void;
  update(event: Pick<MouseEvent, "metaKey" | "ctrlKey">): void;
  reset(): void;
}

// Links look clickable only while the activation modifier is held, since plain clicks do nothing.
export function createTerminalLinkModifierState(
  platform = typeof navigator === "undefined" ? "" : navigator.platform,
): TerminalLinkModifierState {
  let active = false;
  let hoveredLink: TerminalLinkWithDecorations | null = null;

  const syncHoveredLink = () => {
    // xterm swaps link.decorations for a repainting proxy on hover, so write through the link.
    const decorations = hoveredLink?.decorations;
    if (!decorations) return;
    decorations.pointerCursor = active;
    decorations.underline = active;
  };
  const setActive = (next: boolean) => {
    if (next === active) return;
    active = next;
    syncHoveredLink();
  };

  return {
    isActive: () => active,
    createDecorations: () => ({ pointerCursor: active, underline: active }),
    hover: (link) => {
      hoveredLink = link;
      // xterm installs the proxy right after calling hover; sync once it exists.
      queueMicrotask(() => {
        if (hoveredLink === link) syncHoveredLink();
      });
    },
    leave: (link) => {
      if (hoveredLink === link) hoveredLink = null;
    },
    update: (event) => setActive(isTerminalLinkActivation(event, platform)),
    reset: () => setActive(false),
  };
}
