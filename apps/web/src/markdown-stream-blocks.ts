import { resolveMarkdownFileChipMeta } from "./markdown-file-chip";
import { resolveInlineCodeFileHref } from "./markdown-inline-code";

// Footnotes, raw HTML, container directives and display math can tie blocks together.
// `<details>` holds later blocks even when it opens mid-line.
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:<[A-Za-z!?/]|:::|\$\$)|\[\^|<\/?(?:details|summary)\b/im;
// Link definitions apply document-wide, even inside quotes or list items and with multiline labels.
const REFERENCE_DEFINITION_PATTERN =
  /^[ \t]*(?:(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))[ \t]*)*\[(?:\\[\s\S]|[^[\]\\])+\]:/m;
// Markdown's blank lines hold only spaces and tabs; `trim()` would also drop a nonbreaking space.
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// A fence may open on a list item's marker line (`1. \`\`\`sh`).
const FENCE_PATTERN = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})/;

function fenceOpener(line: string): string | undefined {
  const match = FENCE_PATTERN.exec(line);
  const opener = match?.[1];
  // A backtick fence's info string has no backticks; "```a``` b" is inline code.
  if (!opener || (opener[0] === "`" && line.slice(match[0].length).includes("`"))) return undefined;
  return opener;
}

/** A closing fence stands alone on its line, with nothing but spaces and tabs around it. */
function isBareFenceLine(line: string, opener: string): boolean {
  const start = line.indexOf(opener);
  return (
    BLANK_LINE_PATTERN.test(line.slice(0, start)) &&
    BLANK_LINE_PATTERN.test(line.slice(start + opener.length))
  );
}
// After a blank line these still continue the previous block: a list item or indented content.
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/**
 * Cuts Markdown at blank lines that close every open block, so each piece renders exactly as it
 * would inside the whole text. Returns null when the text uses syntax that spans blocks.
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  if (
    text.includes("\r") ||
    DOCUMENT_WIDE_SYNTAX.test(text) ||
    REFERENCE_DEFINITION_PATTERN.test(text)
  ) {
    return null;
  }
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlankLine = false;
  for (const line of text.split("\n")) {
    const opener = fenceOpener(line);
    if (fence !== null) {
      // A line left of an indented fence may end the list item holding it, which isn't tracked.
      if (/\S/.test(line.slice(0, fenceIndent))) break;
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        isBareFenceLine(line, opener)
      ) {
        fence = null;
      }
    } else if (BLANK_LINE_PATTERN.test(line)) {
      afterBlankLine = true;
    } else {
      if (afterBlankLine && lineStart > blockStart && !CONTINUATION_PATTERN.test(line)) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlankLine = false;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}

const LINK_DESTINATION_PATTERN = /\]\(\s*(<[^>\n]*>|[^\s)]+)/g;
const INLINE_CODE_SPAN_PATTERN = /`([^`\n]+)`/g;
// Inline code in a link's label is not turned into a chip; the destination is.
const LINK_LABEL_PATTERN = /\[[^\]\n]*\](?=\()/g;

/** The text outside fenced code, which renders literally and holds no links or chips. */
function textOutsideFences(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const opener = fenceOpener(line);
    if (fence === null) {
      if (opener) fence = opener;
      else kept.push(line);
    } else if (opener && opener[0] === fence[0] && opener.length >= fence.length) {
      if (isBareFenceLine(line, opener)) fence = null;
    }
  }
  return kept.join("\n");
}

/**
 * The files a message's links and inline code name, found by a quick scan rather than a parse,
 * so file chips rendered block by block still tell same-named files apart across blocks.
 */
export function collectMessageFileChipPaths(text: string, cwd: string | undefined): string[] {
  // Only link destinations and inline code can contribute a file chip.
  if (!text.includes("](") && !text.includes("`")) return [];
  const paths = new Set<string>();
  const prose = textOutsideFences(text);
  for (const [, destination = ""] of prose.matchAll(LINK_DESTINATION_PATTERN)) {
    const href = destination.startsWith("<") ? destination.slice(1, -1) : destination;
    const meta = resolveMarkdownFileChipMeta(href, cwd);
    if (meta) paths.add(meta.filePath);
  }
  for (const [, code = ""] of prose
    .replace(LINK_LABEL_PATTERN, "[]")
    .matchAll(INLINE_CODE_SPAN_PATTERN)) {
    const href = resolveInlineCodeFileHref(code, cwd);
    const meta = href ? resolveMarkdownFileChipMeta(href, cwd) : null;
    if (meta) paths.add(meta.filePath);
  }
  return [...paths];
}
