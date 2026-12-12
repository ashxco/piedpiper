import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

/**
 * Truncates in the middle for strings that carry meaning at both ends (branch names, paths),
 * so `feature/cache-main-20260918-180825` keeps the date that tells two branches apart.
 *
 * CSS has no middle ellipsis, so the string is split into a head that truncates and a tail
 * that does not. Both halves are real text: selection and copy give the whole string.
 */
export function MiddleTruncate({
  value,
  tail,
  showTitle = true,
  className,
  ...props
}: Omit<ComponentProps<"span">, "children"> & {
  value: string;
  /** Characters kept at the end. Defaults to the last path segment, capped, or 10. */
  tail?: number;
  /** The full value on hover. Off where a tooltip already carries it. */
  showTitle?: boolean;
}) {
  const split = splitForMiddleTruncate(value, tail);
  return (
    <span
      {...(showTitle ? { title: value } : {})}
      className={cn("inline-flex min-w-0 max-w-full overflow-hidden whitespace-nowrap", className)}
      {...props}
    >
      {split ? (
        <>
          {/* Each half is its own line box, so pre keeps a space at the cut from collapsing. */}
          <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{split.head}</span>
          <span className="shrink-0 whitespace-pre">{split.tail}</span>
        </>
      ) : (
        <span className="min-w-0 truncate">{value}</span>
      )}
    </span>
  );
}

let graphemes: Intl.Segmenter | undefined;
const DEFAULT_TAIL = 10;
const MAX_SEGMENT_TAIL = 16;

/**
 * Where to cut. A path keeps its last segment when that is short enough to be the useful
 * part; anything else keeps a fixed count. Nothing is split when the tail would be most of
 * the string.
 */
export function splitForMiddleTruncate(
  value: string,
  tail?: number,
): { head: string; tail: string } | null {
  // Code points, not UTF-16 units, so a cut never lands inside a surrogate pair.
  const chars = Array.from(value);
  let keep = tail ?? DEFAULT_TAIL;
  if (tail === undefined) {
    const slash = chars.lastIndexOf("/");
    if (slash > 0 && slash < chars.length - 1) {
      const segment = chars.length - slash - 1;
      keep = segment <= MAX_SEGMENT_TAIL ? segment : DEFAULT_TAIL;
    }
  }
  if (keep <= 0 || chars.length <= keep + 4) return null;
  const cut = chars.length - keep;
  const boundary = snapToGraphemeStart(value, chars.slice(0, cut).join("").length);
  if (boundary === 0) return null;
  return { head: value.slice(0, boundary), tail: value.slice(boundary) };
}

function snapToGraphemeStart(text: string, index: number) {
  // Printable ASCII has no multi-character clusters, so skip the segmenter for it.
  if (typeof Intl.Segmenter === "undefined") {
    while (index > 0 && /^\p{M}/u.test(text.slice(index, index + 2))) index -= 1;
    return index;
  }
  if (!/[^\x20-\x7E]/.test(text)) return index;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const segments = graphemes.segment(text);
  let boundary = segments.containing(index)!.index;
  // Segmenter splits some dependent vowel signs (Myanmar ာ) off their letter; move before the letter.
  while (boundary > 0 && /^\p{M}/u.test(text.slice(boundary, boundary + 2))) {
    boundary = segments.containing(boundary - 1)!.index;
  }
  return boundary;
}
