import type { ReviewCommentContext } from "../src/reviewCommentContext";

/**
 * Writes diff review comments into a message the way the removed diff panel sent them, so tests can
 * build the messages old threads still hold. The app itself only parses this format now.
 */

const TRAILING_TERMINAL_BLOCK_PATTERN = /\n*<terminal_context>\n[\s\S]*?\n<\/terminal_context>\s*$/;

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "&#10;");
}

// Comment and diff text must not be able to open or close a context block, in this format or the terminal one.
function escapeBlockTags(value: string): string {
  return value
    .replace(/&(?=(?:amp;)*lt;\/?(?:review_comment|terminal_context))/gi, "&amp;")
    .replace(/<(?=\/?(?:review_comment|terminal_context))/gi, "&lt;");
}

/** The fence is always longer than any backtick run in the contents, so they cannot close it. */
function formatReviewCommentFence(language: string, contents: string): string {
  const longestBacktickRun = Math.max(
    0,
    ...Array.from(contents.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(Math.max(3, longestBacktickRun + 1));
  return [`${fence}${language}`, contents.replace(/\n+$/, ""), fence].join("\n");
}

export function formatReviewCommentContext(comment: ReviewCommentContext): string {
  return [
    [
      "<review_comment",
      ` sectionId="${escapeAttribute(comment.sectionId)}"`,
      ` sectionTitle="${escapeAttribute(comment.sectionTitle)}"`,
      ` filePath="${escapeAttribute(comment.filePath)}"`,
      ` startIndex="${comment.startIndex}"`,
      ` endIndex="${comment.endIndex}"`,
      ` rangeLabel="${escapeAttribute(comment.rangeLabel)}"`,
      ">",
    ].join(""),
    escapeBlockTags(comment.text.trim()),
    formatReviewCommentFence("diff", escapeBlockTags(comment.diff)),
    "</review_comment>",
  ].join("\n");
}

/** Adds the comment blocks after the prompt, ahead of any trailing terminal context block. */
export function appendReviewCommentsToPrompt(
  prompt: string,
  comments: ReadonlyArray<ReviewCommentContext>,
): string {
  if (comments.length === 0) return prompt;
  const blocks = comments.map(formatReviewCommentContext).join("\n\n");
  const terminalBlock = TRAILING_TERMINAL_BLOCK_PATTERN.exec(prompt);
  const promptText = (terminalBlock ? prompt.slice(0, terminalBlock.index) : prompt).trim();
  const terminalText = terminalBlock ? terminalBlock[0].trim() : "";
  return [promptText, blocks, terminalText].filter((part) => part.length > 0).join("\n\n");
}
