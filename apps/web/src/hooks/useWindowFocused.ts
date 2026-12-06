import { useSyncExternalStore } from "react";

import { isWindowFocused } from "../threadNotifications";

function subscribeWindowFocused(onChange: () => void): () => void {
  window.addEventListener("focus", onChange);
  window.addEventListener("blur", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("blur", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

/** True while the window is visible and focused, so the person can be looking at it. */
export function useWindowFocused(): boolean {
  return useSyncExternalStore(subscribeWindowFocused, isWindowFocused, () => true);
}
