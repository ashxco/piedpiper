import { isMacPlatform } from "./utils";

export function isTerminalFindShortcut(event: KeyboardEvent, platform = navigator.platform) {
  if (event.isComposing || event.altKey || event.key.toLowerCase() !== "f") return false;
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey && !event.shiftKey
    : event.ctrlKey && event.shiftKey && !event.metaKey;
}

export function isTerminalFocused(): boolean {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  if (!activeElement.isConnected) return false;
  if (activeElement.classList.contains("xterm-helper-textarea")) return true;
  return activeElement.closest(".thread-terminal-drawer .xterm, [data-terminal-find]") !== null;
}
