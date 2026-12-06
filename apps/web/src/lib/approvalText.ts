export interface ApprovalTextPart {
  readonly text: string;
  /** Set when `text` names a character a screen would not draw. */
  readonly named?: true;
}

// Control, format, separator and ignorable characters draw as nothing or as a blank box, and some
// reorder the text beside them. A line feed and a tab draw as themselves and are not in the set.
/* oxlint-disable-next-line no-control-regex -- matching control characters is the point */
const UNDRAWN = /[\0-\x08\x0B-\x1F\x7F-\x9F\p{Zl}\p{Zp}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const UNDRAWN_NAMES: Readonly<Record<string, string>> = {
  "\r": "\\r",
  "\b": "\\b",
  "\u001B": "\\e",
};
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
// The pictographic range also holds code points reserved for emoji that do not exist yet.
const EMOJI = /^\p{Emoji}$/u;
const SKIN_TONE_BASE = /^\p{Emoji_Modifier_Base}$/u;
const JOINER = 0x200d;
const TEXT_SELECTOR = 0xfe0e;
const EMOJI_SELECTOR = 0xfe0f;
const KEYCAP = 0x20e3;

const isSkinTone = (codePoint: number) => codePoint >= 0x1f3fb && codePoint <= 0x1f3ff;
// An emoji that is not a skin tone, which only colours the emoji before it.
const isPicture = (codePoint: number) => {
  if (codePoint < 0 || isSkinTone(codePoint)) return false;
  const character = String.fromCodePoint(codePoint);
  return PICTOGRAPH.test(character) && EMOJI.test(character);
};
// A digit, # or *.
const isKeycapBase = (codePoint: number) =>
  (codePoint >= 0x30 && codePoint <= 0x39) || codePoint === 0x23 || codePoint === 0x2a;

/** The code point that ends at `end`, or -1 at the start of the text. */
function codePointBefore(text: string, end: number): number {
  if (end <= 0) return -1;
  const unit = text.charCodeAt(end - 1);
  if (unit >= 0xdc00 && unit <= 0xdfff && end >= 2) {
    const lead = text.charCodeAt(end - 2);
    if (lead >= 0xd800 && lead <= 0xdbff) return text.codePointAt(end - 2) ?? unit;
  }
  return unit;
}

/**
 * Whether the undrawn character at `index` is part of an emoji: a joiner directly between two
 * emoji, or a presentation selector directly after an emoji or in a keycap. It reads at most two
 * code points before the character and one after it.
 */
function isInsideEmoji(text: string, index: number, codePoint: number): boolean {
  if (codePoint !== JOINER && codePoint !== EMOJI_SELECTOR && codePoint !== TEXT_SELECTOR) {
    return false;
  }
  const before = codePointBefore(text, index);
  const after = text.codePointAt(index + 1) ?? -1;
  if (codePoint !== JOINER) {
    return (
      isPicture(before) ||
      (codePoint === EMOJI_SELECTOR && isKeycapBase(before) && after === KEYCAP)
    );
  }
  if (!isPicture(after)) return false;
  if (isPicture(before)) return true;
  // The emoji before the joiner may end in its emoji selector or its skin tone.
  const base = codePointBefore(text, index - (before > 0xffff ? 2 : 1));
  if (before === EMOJI_SELECTOR) return isPicture(base);
  return isSkinTone(before) && base >= 0 && SKIN_TONE_BASE.test(String.fromCodePoint(base));
}

/**
 * Approval text in parts, each character a screen would not draw (controls, bidi overrides,
 * zero-width and other format characters) replaced by its name, so what is approved is what will
 * run. A run of named characters is one part. One pass over the text.
 */
export function approvalTextParts(text: string): ApprovalTextPart[] {
  const parts: ApprovalTextPart[] = [];
  let end = 0;
  let names = "";
  for (const match of text.matchAll(UNDRAWN)) {
    const [character] = match;
    const codePoint = character.codePointAt(0) ?? 0;
    if (isInsideEmoji(text, match.index, codePoint)) continue;
    if (match.index > end) {
      if (names !== "") parts.push({ text: names, named: true });
      parts.push({ text: text.slice(end, match.index) });
      names = "";
    }
    names +=
      UNDRAWN_NAMES[character] ?? `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
    end = match.index + character.length;
  }
  if (names !== "") parts.push({ text: names, named: true });
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
