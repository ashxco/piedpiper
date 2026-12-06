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

/** `sliceSurrogateSafe` that also never cuts a combining mark (an accent) off its letter. */
export function sliceMarkSafe(text: string, end: number): string {
  let safeEnd = Math.min(end, text.length);
  while (safeEnd > 0 && /\p{M}/u.test(text.charAt(safeEnd))) {
    safeEnd -= 1;
  }
  return sliceSurrogateSafe(text, safeEnd);
}
