import { useEffect, useState } from "react";

/**
 * Whether content that collapses away when `open` turns false should still be mounted:
 * true while open, and for `exitMs` after it closes so the collapse can play. Content
 * that is not mounted does no work (animation loops, timers) and leaves the a11y tree.
 */
export function useCollapsePresence(open: boolean, exitMs: number): boolean {
  const [closing, setClosing] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setClosing(!open);
  }
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setClosing(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [closing, exitMs]);
  return open || closing;
}
