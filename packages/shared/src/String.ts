export function truncate(text: string, maxLength = 50): string {
  const trimmed = text.trim();
  // Count code points so surrogate pairs (emoji) are never split.
  const characters = Array.from(trimmed);
  if (characters.length <= maxLength) {
    return trimmed;
  }

  let end = Math.trunc(maxLength);
  // Never cut a combining mark off its base character.
  while (end > 0 && /\p{M}/u.test(characters[end] ?? "")) {
    end -= 1;
  }
  // Regional indicators pair up from the start of their run, so an odd count
  // before the cut means it would split a flag.
  if (/\p{RI}/u.test(characters[end] ?? "")) {
    let pairedIndicators = 0;
    while (/\p{RI}/u.test(characters[end - 1 - pairedIndicators] ?? "")) {
      pairedIndicators += 1;
    }
    end -= pairedIndicators % 2;
  }

  return `${characters.slice(0, end).join("").trimEnd()}...`;
}

/** Returns `end`, moved back one code unit when cutting there would split a surrogate pair. */
export function surrogateSafeEnd(text: string, end: number): number {
  if (end <= 0 || end >= text.length) return Math.max(0, Math.min(end, text.length));
  const previous = text.charCodeAt(end - 1);
  return previous >= 0xd800 && previous <= 0xdbff ? end - 1 : end;
}

/** `text.slice(0, end)` that never ends on half of an emoji or other astral character. */
export function sliceSurrogateSafe(text: string, end: number): string {
  return text.slice(0, surrogateSafeEnd(text, end));
}

// Punctuation and symbols from CJK Symbols and Punctuation and from Halfwidth and Fullwidth Forms,
// plus the Arabic-script comma, semicolon, question mark, and full stop.
export const SCRIPT_PUNCTUATION_PATTERN =
  /(?=[\u3000-\u303F\uFF00-\uFFEF\u060C\u061B\u061F\u06D4])[\p{P}\p{S}]/u;
/** Where ASCII text runs into such a mark, or -1. Unicode before it may make the mark part of the text. */
export function scriptPunctuationAfterAscii(text: string): number {
  const index = text.search(/[^!-~]/u);
  return index > 0 && SCRIPT_PUNCTUATION_PATTERN.test(text.charAt(index)) ? index : -1;
}
