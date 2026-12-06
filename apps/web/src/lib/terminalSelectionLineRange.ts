/**
 * 1-based rows of a selection that hold text. `selectionText` is the selection as the terminal
 * returns it, one line per row: blank rows dragged over add only newlines, so they are skipped at
 * both ends. Soft-wrapped rows come back joined, which leaves the end approximate for them.
 */
export function terminalSelectionLineRange(
  startRow: number,
  selectionText: string,
): { lineStart: number; lineEnd: number } {
  const lines = selectionText.replace(/\r\n/g, "\n").split("\n");
  const first = lines.findIndex((line) => line.length > 0);
  const last = lines.findLastIndex((line) => line.length > 0);
  return {
    lineStart: startRow + 1 + Math.max(0, first),
    lineEnd: startRow + 1 + Math.max(0, last),
  };
}
