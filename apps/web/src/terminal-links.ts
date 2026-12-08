import { isMacPlatform } from "./lib/utils";

export type TerminalLinkKind = "url" | "path";

export interface TerminalLinkMatch {
  kind: TerminalLinkKind;
  text: string;
  start: number;
  end: number;
  /**
   * `text` cut after its `:line:col`, or with its closing `(line,col)` read as one. Only the
   * filesystem can tell grep's `./a.js:1:function` or MSBuild's `/a.cs(1,2)` from a name that
   * holds those characters, so this stands in when `text` as a whole is not a file.
   */
  fallback?: { text: string; end: number };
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
const URL_PATTERN = /https?:\/\/[^\s"'`<>]+/giu;
// The default PowerShell prompt delimits its unquoted path with `PS ` and `>`.
const POWERSHELL_PROMPT_PATH_PATTERN = /^PS ((?:[A-Za-z]:[\\/]|\\\\|\/)[^>\r\n]*)>/u;
// Bare relative paths start only at a segment boundary (lookbehind) so Unicode names stay whole
// and separator-free output is not rescanned at every suffix.
// Brackets must pair so a bare path cannot absorb a run of `]`.
// Parentheses count only before a slash, so `src/foo.ts(3,10)` stays a compiler location; a
// TypeScript `file.ts(3,10): error TS…` location is kept and rewritten to `file.ts:3:10`.
const FILE_PATH_PATTERN =
  /(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\)[^\s"'`<>]+|(?<![\p{L}\p{M}\p{N}._-])[\p{L}\p{M}\p{N}._-]+(?:[\\/](?:[\p{L}\p{M}\p{N}._$+@-]|\[{1,2}[\p{L}\p{M}\p{N}._-]+\]{1,2}|\([\p{L}\p{M}\p{N}._-]+\)(?=[\\/]))+)+(?:(?::\d+){1,2}|\(\d+,\d+\)(?=:\s+(?:error|warning) TS\d+:))?/gu;
// Between its quotes a path may hold spaces: a root or `dir/` and the rest, or a spaced `name.ext`.
// A `:line:col` position may follow the closing quote.
const QUOTED_PATH_CONTENT_PATTERN =
  /^(?:(?:~[\\/]|\.{1,2}[\\/]|\/|[A-Za-z]:[\\/]|\\\\|[\p{L}\p{M}\p{N}._ -]+[\\/])[^\r\n]*|[\p{L}\p{M}\p{N}._ -]+\.[\p{L}\p{M}\p{N}_-]+(?::\d+){0,2})$/u;
const POSITION_AFTER_QUOTE_PATTERN = /(?::\d+){0,2}/uy;
const LATIN_WORD_CHARACTER_PATTERN = /^[\p{Script=Latin}\p{N}]$/u;
// The prefix of a string literal, as in Python's `b'my dir/a.txt'`.
const STRING_PREFIX_PATTERN = /(?<![\p{L}\p{N}_])[bfru]{1,2}$/iu;
// The `:line` or `:line:col` that grep, ripgrep and Ruby backtraces follow with a colon and text.
const POSITION_BEFORE_TEXT_PATTERN = /^.+?(?::\d+){1,2}(?=:)/u;
const POSITIONS_ONLY_PATTERN = /^(?::\d+)+$/u;
// The `(line)` or `(line,col)` that MSBuild, MSVC and PHP stack frames put right after a file name.
const PARENTHESIZED_POSITION_PATTERN = /(?<![\\/])\((\d+)(?:,(\d+))?\)$/u;
// The `, line 12` that a Python traceback puts after the quoted file name.
const LINE_AFTER_QUOTE_PATTERN = /^", line (\d+)\b/u;
// Punctuation and symbols from CJK Symbols and Punctuation and from Halfwidth and Fullwidth Forms,
// plus the Arabic-script comma, semicolon, question mark, and full stop.
const SCRIPT_PUNCTUATION_PATTERN =
  /(?=[\u3000-\u303F\uFF00-\uFFEF\u060C\u061B\u061F\u06D4])[\p{P}\p{S}]/u;
// What tsc prints after a `file.ts(line,col)` location.
const TYPESCRIPT_DIAGNOSTIC_SUFFIX = /^:\s+(?:error|warning) TS\d+:/u;
const TRAILING_PUNCTUATION_PATTERN = /[.,;!?]+$/;
// Paths also drop a trailing colon: compilers end `file:line:col:` with one.
const TRAILING_PATH_PUNCTUATION_PATTERN = /(?<![.,;:!?])[.,;:!?]+$/;
// A question mark is legal in filenames; only exclude query-bearing request targets.
const REQUEST_ROUTE_PATTERN =
  /(?:^|[\s"'`])(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE|proxying)\s+["'`]?(?:\/|[A-Za-z0-9_-]+\/)[^\s?]*\?\S*/g;
// The tail of `redis://host/0` or `file:///a.mjs` is not a path; one-letter schemes stay drives.
const SCHEME_URL_PATTERN = /(?<![A-Za-z\d+.-])[+-]?[A-Za-z][A-Za-z\d+.-]+:\/\/[^\s"'`<>]+/gu;
// Nor is the tail of an SCP-style Git remote such as `git@github.com:acme/widgets.git`. Only a
// path wholly inside the tail is dropped, so `src/contact@support.vue:12:3` keeps its link.
const SCP_REMOTE_PATTERN = /(?<![\w.@-])[\w.-]+@[\w.-]+:[^\s"'`<>]+/gu;
// A local file URL, as in a Node ESM stack frame; `file:////server` and `file://host/` are not.
const LOCAL_FILE_URL_PATTERN = /^file:\/\/(?:localhost)?\/(?![\\/])/iu;
const FILE_URL_POSITION_PATTERN = /:(\d+)(?::(\d+))?$/u;

/** Where ASCII text runs into such a mark, or -1. Unicode before it may make the mark part of the text. */
function scriptPunctuationAfterAscii(text: string): number {
  const index = text.search(/[^!-~]/u);
  return index > 0 && SCRIPT_PUNCTUATION_PATTERN.test(text.charAt(index)) ? index : -1;
}

// `emphasis` is the run of `*` directly before the match, as in `**https://example.com**`.
function trimClosingDelimiters(rawValue: string, kind: TerminalLinkKind, emphasis: string): string {
  // A URL or path that is ASCII up to a full-width mark ends there.
  const stop = scriptPunctuationAfterAscii(rawValue);
  const value = stop > 0 ? rawValue.slice(0, stop) : rawValue;
  const trailingPunctuation =
    kind === "path" ? TRAILING_PATH_PUNCTUATION_PATTERN : TRAILING_PUNCTUATION_PATTERN;
  const unpunctuated = value.replace(trailingPunctuation, "");
  // Only the marks that close the emphasis go; `https://example.com/?q=*` keeps its own.
  const closesEmphasis = emphasis.length > 0 && unpunctuated.endsWith(emphasis);
  const output = closesEmphasis
    ? unpunctuated.slice(0, -emphasis.length).replace(trailingPunctuation, "")
    : unpunctuated;
  if (output.length === 0) return output;

  // Count once and trim by index: recounting per character is quadratic on long `]]]` runs.
  const excess = new Map<string, number>(
    (
      [
        ["(", ")"],
        ["[", "]"],
        ["{", "}"],
      ] as const
    ).map(([open, close]) => [close, output.split(close).length - output.split(open).length]),
  );
  let end = output.length;
  // Walk the suffix in order so mixed wrappers such as `[(url)]` peel from the outside in.
  for (let close = output.charAt(end - 1); (excess.get(close) ?? 0) > 0; ) {
    excess.set(close, (excess.get(close) ?? 0) - 1);
    end -= 1;
    close = output.charAt(end - 1);
  }
  // Peeling a closer can expose sentence punctuation, as in `(see https://example.com/docs.)`.
  const peeled = output.slice(0, end).replace(trailingPunctuation, "");
  // It can also expose the closing marks, as in `(**https://example.com**)`, if none went yet.
  return !closesEmphasis && end < output.length && emphasis.length > 0 && peeled.endsWith(emphasis)
    ? trimClosingDelimiters(peeled.slice(0, -emphasis.length), kind, "")
    : peeled;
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
  const trimmed = trimClosingDelimiters(raw, "path", line.slice(emphasisStart, start));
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
    if (rawMatch.index === undefined) continue;
    const quotedPath = rawMatch.groups?.path;
    const position = rawMatch.groups?.position ?? "";
    const raw = quotedPath === undefined ? rawMatch[0] : quotedPath + position;
    const start = rawMatch.index + (quotedPath === undefined ? 0 : 1);
    if (raw.length === 0) continue;

    let emphasisStart = start;
    while (line.charAt(emphasisStart - 1) === "*") emphasisStart -= 1;
    const emphasis = line.slice(emphasisStart, start);
    const trimmed = quotedPath === undefined ? trimClosingDelimiters(raw, kind, emphasis) : raw;
    if (trimmed.length === 0) continue;
    if (kind === "path" && isTerminalUrl(trimmed)) continue;

    const isUnquotedPath = kind === "path" && quotedPath === undefined;
    const cut = isUnquotedPath ? POSITION_BEFORE_TEXT_PATTERN.exec(trimmed)?.[0] : undefined;
    // What follows `main.c:10` in `main.c:10:5` is its column, not text.
    const positionFallback =
      cut !== undefined && !POSITIONS_ONLY_PATTERN.test(trimmed.slice(cut.length))
        ? cut
        : undefined;
    const text =
      kind === "path" && TYPESCRIPT_DIAGNOSTIC_SUFFIX.test(line.slice(start + trimmed.length))
        ? trimmed.replace(/\((\d+),(\d+)\)$/, ":$1:$2")
        : trimmed;
    const located = isUnquotedPath
      ? text.replace(PARENTHESIZED_POSITION_PATTERN, (_, row: string, column?: string) =>
          column === undefined ? `:${row}` : `:${row}:${column}`,
        )
      : text;
    const lineAfterQuote =
      quotedPath !== undefined && !/:\d+$/u.test(trimmed)
        ? LINE_AFTER_QUOTE_PATTERN.exec(line.slice(start + trimmed.length))?.[1]
        : undefined;

    const candidate: TerminalLinkMatch = {
      kind,
      text: lineAfterQuote === undefined ? text : `${text}:${lineAfterQuote}`,
      start,
      // A position outside the quotes spans the closing quote in the terminal buffer.
      end: start + trimmed.length + (position.length > 0 ? 1 : 0),
      ...(positionFallback !== undefined
        ? { fallback: { text: positionFallback, end: start + positionFallback.length } }
        : located !== text
          ? { fallback: { text: located, end: start + trimmed.length } }
          : {}),
    };

    const collides = [...existing, ...matches].some((other) => overlaps(candidate, other));
    if (collides) continue;

    matches.push(candidate);
  }

  return matches;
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

export function extractTerminalLinks(line: string): TerminalLinkMatch[] {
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
  const quotedMatches = collectMatches(line, "path", quotedPathCandidates(line), [
    ...promptMatches,
    ...urlMatches,
  ]);
  const pathMatches = collectMatches(line, "path", separatedLine.matchAll(FILE_PATH_PATTERN), [
    ...promptMatches,
    ...urlMatches,
    ...quotedMatches,
  ]);
  return [...promptMatches, ...urlMatches, ...quotedMatches, ...pathMatches]
    .filter(
      (match) =>
        (match.kind === "url" && !fileMatches.some((file) => overlaps(match, file))) ||
        (!nonPathRanges.some((range) => overlaps(match, range)) &&
          !remoteTails.some((tail) => match.start >= tail.start && match.end <= tail.end)),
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
