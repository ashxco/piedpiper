/** A comment on diff lines, parsed back from a message sent before the diff panel was removed. */
export interface ReviewCommentContext {
  readonly id: string;
  /** The diff view the lines belong to (a turn, all turns, uncommitted or branch). */
  readonly sectionId: string;
  readonly sectionTitle: string;
  readonly filePath: string;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly rangeLabel: string;
  readonly text: string;
  readonly diff: string;
}

const OPENING_TAG = "<review_comment";
const CLOSING_TAG = "</review_comment>";
const BLOCK_PATTERN = /^<review_comment\b([^>\n]*)>\n([\s\S]*)\n<\/review_comment>$/;
const ATTRIBUTE_PATTERN = /([a-zA-Z][a-zA-Z0-9_-]*)="([^"]*)"/g;

function unescapeAttribute(value: string): string {
  return value
    .replace(/&#10;/g, "\n")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

// Sent comment and diff text had its context-block tags escaped, in this format and the terminal one.
function unescapeBlockTags(value: string): string {
  return value
    .replace(/&lt;(?=\/?(?:review_comment|terminal_context))/gi, "<")
    .replace(/&amp;(?=(?:amp;)*lt;\/?(?:review_comment|terminal_context))/gi, "&");
}

function parseReviewCommentBody(body: string): { text: string; diff: string } | null {
  const closingFence = /(?:^|\n)(`{3,})$/.exec(body);
  if (!closingFence) return null;
  const fence = closingFence[1]!;
  const beforeClosingFence = body.slice(0, closingFence.index);
  const openingLine = `${fence}diff\n`;
  // The contents hold no backtick run this long, so the last match is the real opening fence.
  const openingIndex = beforeClosingFence.lastIndexOf(openingLine);
  if (openingIndex < 0) return null;
  if (openingIndex > 0 && beforeClosingFence[openingIndex - 1] !== "\n") return null;
  return {
    text: unescapeBlockTags(beforeClosingFence.slice(0, openingIndex).trim()),
    diff: unescapeBlockTags(beforeClosingFence.slice(openingIndex + openingLine.length)),
  };
}

function parseReviewCommentBlock(block: string, index: number): ReviewCommentContext | null {
  const match = BLOCK_PATTERN.exec(block);
  if (!match) return null;
  const attributes: Record<string, string> = {};
  for (const attribute of match[1]!.matchAll(ATTRIBUTE_PATTERN)) {
    attributes[attribute[1]!] = unescapeAttribute(attribute[2] ?? "");
  }
  const filePath = attributes.filePath?.trim();
  const sectionId = attributes.sectionId?.trim();
  const startIndex = /^\d+$/.test(attributes.startIndex ?? "") ? Number(attributes.startIndex) : -1;
  const endIndex = /^\d+$/.test(attributes.endIndex ?? "") ? Number(attributes.endIndex) : -1;
  if (!filePath || !sectionId || startIndex < 0 || endIndex < 0) return null;
  const body = parseReviewCommentBody(match[2]!);
  if (!body) return null;
  return {
    id: `review-comment:${index}:${sectionId}:${filePath}:${startIndex}:${endIndex}`,
    sectionId,
    sectionTitle: attributes.sectionTitle?.trim() || "Review",
    filePath,
    startIndex: Math.min(startIndex, endIndex),
    endIndex: Math.max(startIndex, endIndex),
    rangeLabel: attributes.rangeLabel?.trim() || "line",
    text: body.text,
    diff: body.diff,
  };
}

function findLastOpeningTag(text: string): number {
  let index = text.lastIndexOf(OPENING_TAG);
  while (index > 0 && text[index - 1] !== "\n") {
    index = text.lastIndexOf(OPENING_TAG, index - 1);
  }
  return index;
}

/**
 * Splits the comment blocks off the end of a sent message. Remove a trailing terminal block first.
 * Only trailing blocks count, so a prompt that quotes the format mid-text stays plain text.
 */
export function extractTrailingReviewComments(prompt: string): {
  promptText: string;
  comments: ReviewCommentContext[];
} {
  const comments: ReviewCommentContext[] = [];
  let remaining = prompt.trimEnd();
  while (remaining.endsWith(`\n${CLOSING_TAG}`)) {
    const openingIndex = findLastOpeningTag(remaining);
    if (openingIndex < 0) break;
    const comment = parseReviewCommentBlock(remaining.slice(openingIndex), comments.length);
    if (!comment) break;
    comments.unshift(comment);
    remaining = remaining.slice(0, openingIndex).trimEnd();
  }
  return { promptText: comments.length > 0 ? remaining : prompt, comments };
}

export function stripTrailingReviewComments(prompt: string): string {
  return extractTrailingReviewComments(prompt).promptText;
}
