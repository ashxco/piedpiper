import {
  type CommandId,
  EventId,
  type OrchestrationCommand,
  type ThreadId,
} from "@piedpiper/contracts";

// An opening fence may sit at any indentation, since fences inside list
// items are indented past the marker. A closing fence may be indented at most
// three spaces more than its opener. Deeper lines are content in the block.
// A backtick fence's info string cannot hold a backtick, so "```npm test``` runs"
// is inline code.
const MARKDOWN_FENCE_PATTERN = /^([ \t]*)(`{3,}(?![^`\r\n]*`)|~{3,})/;
const LIST_MARKER_PATTERN = /[-*+]|\d{1,9}[.)]/y;
// CommonMark blank lines hold only spaces and tabs. Other whitespace, such as
// a no-break space, is paragraph content.
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// A bullet or ordered marker followed by whitespace, at any indentation so
// nested items count. The trailing space is required, so a partial `-` or
// `1.` never matches before the model finishes the marker.
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
// A section title: an ATX heading, or a line of only bold text, which models
// often use as a heading.
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
// An unindented ATX heading ends the paragraph or list above it, even with no
// blank line between them. A bold line would continue the paragraph instead.
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/;

/**
 * Splits buffered assistant text at the last blank line, closing code fence,
 * or list item start that is not inside an open fenced code block. `ready` is
 * safe to deliver now because the markdown before it will not change shape as
 * more text arrives. `rest` stays buffered until the next boundary or
 * completion. Only fully terminated lines count, so a trailing partial line
 * never leaks; a list item start is the one lookahead that may sit on the
 * partial line, since tight lists have no blank lines between items and would
 * otherwise land all at once.
 *
 * A section title holds the boundary until a content line follows it, so a
 * title never lands alone and waits above a block that is still streaming.
 */
export function splitBufferedAssistantText(text: string): { ready: string; rest: string } {
  const boundary = assistantTextReadyBoundary(
    advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, text),
  );
  if (boundary === -1) {
    return { ready: "", rest: text };
  }
  return { ready: text.slice(0, boundary), rest: text.slice(boundary) };
}

// Matches LIST_ITEM_START_PATTERN on the trimmed partial line without copying it.
const PARTIAL_LIST_ITEM_START_PATTERN = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t][ \t\r]*[^ \t\r]/y;

/** Scan state over the terminated lines of `text`, so a longer buffer resumes instead of rescanning. */
export interface AssistantTextScan {
  readonly text: string;
  /** Start of the partial line; every line before it has been scanned. */
  readonly lineStart: number;
  readonly openFence: {
    readonly marker: string;
    readonly indent: number;
    /** A fence opened on a list item line ends with the item, at a line indented less than this. */
    readonly minIndent: number;
  } | null;
  readonly boundary: number;
  readonly titleAwaitingContent: boolean;
}

export const EMPTY_ASSISTANT_TEXT_SCAN: AssistantTextScan = {
  text: "",
  lineStart: 0,
  openFence: null,
  boundary: -1,
  titleAwaitingContent: false,
};

function trimLineEnd(text: string, start: number, end: number): string {
  while (end > start) {
    const char = text.charCodeAt(end - 1);
    if (char !== 32 && char !== 9 && char !== 13) break;
    end--;
  }
  return text.slice(start, end);
}

/** Skips spaces and tabs from `i`, counting columns with CommonMark's 4-column tab stops. */
function skipIndent(line: string, i: number, col: number): { i: number; col: number } {
  for (; i < line.length; i++) {
    const char = line.charCodeAt(i);
    if (char === 32) col++;
    else if (char === 9) col += 4 - (col % 4);
    else break;
  }
  return { i, col };
}

const leadingIndent = (line: string) => skipIndent(line, 0, 0).col;

/** A fence opened after list markers ("- ```", "1. - ~~~"); `indent` is its content column. */
function matchListItemFence(line: string): { marker: string; indent: number } | null {
  let { i, col } = skipIndent(line, 0, 0);
  let matched = false;
  for (;;) {
    LIST_MARKER_PATTERN.lastIndex = i;
    const listMarker = LIST_MARKER_PATTERN.exec(line);
    if (!listMarker) break;
    const afterMarker = col + listMarker[0].length;
    ({ i, col } = skipIndent(line, i + listMarker[0].length, afterMarker));
    if (col === afterMarker || col - afterMarker > 4) return null;
    matched = true;
  }
  if (!matched) return null;
  const fence = MARKDOWN_FENCE_PATTERN.exec(line.slice(i));
  return fence ? { marker: fence[2]!, indent: col } : null;
}

/** Scans the terminated lines of `text`, resuming after `previous` when `text` extends it. */
// Slice equality uses V8's fast string comparison instead of startsWith's code-unit loop on
// growing snapshots.
function extendsPrefix(text: string, prefix: string): boolean {
  if (prefix.length === 0) return true;
  if (text.length < prefix.length) return false;
  return text.length === prefix.length ? text === prefix : text.slice(0, prefix.length) === prefix;
}

export function advanceAssistantTextScan(
  previous: AssistantTextScan,
  text: string,
): AssistantTextScan {
  if (text === previous.text) return previous;
  const resumed = extendsPrefix(text, previous.text);
  let { openFence, boundary, lineStart, titleAwaitingContent } = resumed
    ? previous
    : EMPTY_ASSISTANT_TEXT_SCAN;
  let searchFrom = resumed ? previous.text.length : 0;
  // The previous text ended between a CR and its LF: the LF belongs to the line already scanned.
  if (resumed && text.charCodeAt(searchFrom - 1) === 13 && text.charCodeAt(searchFrom) === 10) {
    if (boundary === lineStart) boundary++;
    lineStart = ++searchFrom;
  }
  // A line ends at LF, CRLF or a bare CR.
  let nextLf = text.indexOf("\n", searchFrom);
  let nextCr = text.indexOf("\r", searchFrom);
  for (;;) {
    let newline = nextLf === -1 ? nextCr : nextCr === -1 || nextLf < nextCr ? nextLf : nextCr;
    if (newline === -1) break;
    const line = trimLineEnd(text, lineStart, newline);
    if (text.charCodeAt(newline) === 13 && text.charCodeAt(newline + 1) === 10) newline++;
    if (
      openFence !== null &&
      openFence.minIndent > 0 &&
      line.length > 0 &&
      leadingIndent(line) < openFence.minIndent
    ) {
      openFence = null;
    }
    if (
      openFence === null &&
      lineStart > 0 &&
      !titleAwaitingContent &&
      LIST_ITEM_START_PATTERN.test(line)
    ) {
      boundary = lineStart;
    }
    const fenceMatch = MARKDOWN_FENCE_PATTERN.exec(line);
    const listFenceMatch = openFence === null && !fenceMatch ? matchListItemFence(line) : null;
    if (fenceMatch) {
      const prefix = fenceMatch[1]!;
      const indent = leadingIndent(prefix);
      const marker = fenceMatch[2]!;
      if (openFence === null) {
        openFence = { marker, indent, minIndent: 0 };
        titleAwaitingContent = false;
      } else if (
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        indent <= openFence.indent + 3 &&
        line.length === prefix.length + marker.length
      ) {
        // CommonMark: a closing fence carries no info string.
        openFence = null;
        boundary = newline + 1;
      }
    } else if (listFenceMatch) {
      openFence = {
        marker: listFenceMatch.marker,
        indent: listFenceMatch.indent,
        minIndent: listFenceMatch.indent,
      };
      titleAwaitingContent = false;
    } else if (openFence === null && BLANK_LINE_PATTERN.test(line) && lineStart > 0) {
      if (!titleAwaitingContent) {
        boundary = newline + 1;
      }
    } else if (openFence === null) {
      if (lineStart > 0 && !titleAwaitingContent && TOP_LEVEL_HEADING_PATTERN.test(line)) {
        boundary = lineStart;
      }
      titleAwaitingContent = SECTION_TITLE_PATTERN.test(line);
    }
    lineStart = newline + 1;
    searchFrom = lineStart;
    if (nextLf !== -1 && nextLf < searchFrom) nextLf = text.indexOf("\n", searchFrom);
    if (nextCr !== -1 && nextCr < searchFrom) nextCr = text.indexOf("\r", searchFrom);
  }
  return { text, lineStart, openFence, boundary, titleAwaitingContent };
}

/** The partial line may still change, so its list item start is checked here, not kept in the scan. */
export function assistantTextReadyBoundary(scan: AssistantTextScan): number {
  if (scan.openFence === null && scan.lineStart > 0 && !scan.titleAwaitingContent) {
    PARTIAL_LIST_ITEM_START_PATTERN.lastIndex = scan.lineStart;
    if (PARTIAL_LIST_ITEM_START_PATTERN.test(scan.text)) return scan.lineStart;
  }
  return scan.boundary;
}

/** Within one timestamp, a start comes before its completion, wherever the rows sit. */
const TASK_LIFECYCLE_ORDER: Readonly<Record<string, number>> = {
  "task.started": 0,
  "task.completed": 1,
};

/**
 * Ids of tasks with a `task.started` and no `task.completed`. Activities can sort out of emit
 * order within one timestamp, so a completion closes its task wherever it sits.
 */
export function openTaskIdsInActivities(
  activities: ReadonlyArray<{
    readonly kind: string;
    readonly payload?: unknown;
    readonly createdAt?: string;
  }>,
): ReadonlyArray<string> {
  const lifecycle = activities
    .filter((activity) => activity.kind === "task.started" || activity.kind === "task.completed")
    .map((activity, index) => ({ activity, index }))
    .toSorted(
      (left, right) =>
        (left.activity.createdAt ?? "").localeCompare(right.activity.createdAt ?? "") ||
        TASK_LIFECYCLE_ORDER[left.activity.kind]! - TASK_LIFECYCLE_ORDER[right.activity.kind]! ||
        left.index - right.index,
    );
  // A fold, not a set difference: Claude can restart a settled task id.
  const open = new Set<string>();
  for (const { activity } of lifecycle) {
    const taskId = (activity.payload as { readonly taskId?: unknown } | null | undefined)?.taskId;
    if (typeof taskId !== "string") continue;
    if (activity.kind === "task.started") open.add(taskId);
    else open.delete(taskId);
  }
  return [...open];
}

/** Commands closing every task left open, for when the Claude process that ran them is gone. */
export function settleOpenTasksCommands(input: {
  readonly threadId: ThreadId;
  readonly activities: ReadonlyArray<{
    readonly kind: string;
    readonly payload?: unknown;
    readonly createdAt?: string;
  }>;
  readonly createdAt: string;
  readonly commandId: () => CommandId;
}): ReadonlyArray<Extract<OrchestrationCommand, { type: "thread.activity.append" }>> {
  return openTaskIdsInActivities(input.activities).map((taskId) => ({
    type: "thread.activity.append",
    commandId: input.commandId(),
    threadId: input.threadId,
    activity: {
      id: EventId.makeUnsafe(crypto.randomUUID()),
      createdAt: input.createdAt,
      tone: "info",
      kind: "task.completed",
      summary: "Task stopped",
      payload: { taskId, status: "stopped" },
      // No turn, so this survives a later revert of the turn it closes in.
      turnId: null,
    },
    createdAt: input.createdAt,
  }));
}
