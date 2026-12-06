import { useSyncExternalStore } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type MatchMediaFn = (
  query: string,
) => Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;

function defaultMatchMedia(): MatchMediaFn | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return (query) => window.matchMedia(query);
}

/** True when the OS asks for reduced motion; false when matchMedia is unavailable or throws. */
export function readPrefersReducedMotion(
  matchMedia: MatchMediaFn | null = defaultMatchMedia(),
): boolean {
  try {
    return matchMedia?.(REDUCED_MOTION_QUERY).matches ?? false;
  } catch {
    return false;
  }
}

/** Subscribes to reduced-motion preference changes; returns the unsubscribe function. */
export function subscribePrefersReducedMotion(
  onChange: () => void,
  matchMedia: MatchMediaFn | null = defaultMatchMedia(),
): () => void {
  try {
    const query = matchMedia?.(REDUCED_MOTION_QUERY);
    if (!query) return () => {};
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  } catch {
    return () => {};
  }
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    (onChange) => subscribePrefersReducedMotion(onChange),
    () => readPrefersReducedMotion(),
    () => false,
  );
}
