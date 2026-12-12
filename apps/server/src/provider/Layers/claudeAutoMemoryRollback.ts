export interface ClaudeAutoMemoryRestore {
  readonly filePath: string;
  /** What the newest removed write left on disk; anything else means another session wrote since. */
  readonly expected: string;
  /** The content before the oldest removed write, or null when that write created the file. */
  readonly restore: string | null;
}

interface ClaudeFileWrite {
  readonly filePath: string;
  readonly before: string | null;
  readonly after: string;
}

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;

const stringOrUndefined = (value: unknown) => (typeof value === "string" ? value : undefined);

/** A Write/Edit tool result's file change, or undefined when it records none. */
export function fileWrite(toolUseResult: unknown): ClaudeFileWrite | undefined {
  const filePath = stringOrUndefined(field(toolUseResult, "filePath"));
  if (filePath === undefined) return undefined;
  const originalFile = field(toolUseResult, "originalFile");
  const before = originalFile === null ? null : stringOrUndefined(originalFile);
  const written = stringOrUndefined(field(toolUseResult, "content"));
  if (written !== undefined && before !== undefined) return { filePath, before, after: written };
  const oldString = stringOrUndefined(field(toolUseResult, "oldString"));
  const newString = stringOrUndefined(field(toolUseResult, "newString"));
  if (typeof before !== "string" || oldString === undefined || newString === undefined) {
    return undefined;
  }
  const after =
    field(toolUseResult, "replaceAll") === true
      ? before.replaceAll(oldString, () => newString)
      : before.replace(oldString, () => newString);
  return { filePath, before, after };
}

// Claude Code stamps a note's frontmatter `modified:` line on every write, after the content the
// transcript records.
export const withoutModifiedStamp = (content: string): string => {
  if (!content.startsWith("---\n")) return content;
  const end = content.indexOf("\n---", 3);
  if (end === -1) return content;
  return content.slice(0, end).replace(/^[ \t]*modified:[^\n]*$/gm, "") + content.slice(end);
};

export function isUnchangedSinceRemovedWrite(
  current: string | undefined,
  restore: ClaudeAutoMemoryRestore,
): boolean {
  return (
    current !== undefined &&
    withoutModifiedStamp(current) === withoutModifiedStamp(restore.expected)
  );
}

// Keeps only each entry's parent link and memory write, so a long transcript is never held whole.
interface TranscriptEntrySummary {
  readonly parentUuid: string | undefined;
  readonly write: ClaudeFileWrite | undefined;
}

/**
 * Claude Code's auto-memory is written with ordinary Write/Edit calls, so the transcript records
 * each write's prior content. Walks the active branch from `headUuid` back to `cursorUuid`
 * (exclusive; null walks to the session start) and returns how to undo the memory writes on it.
 */
export function createClaudeAutoMemoryRestoreCollector(
  isMemoryPath: (filePath: string) => boolean,
) {
  const entries = new Map<string, TranscriptEntrySummary>();
  let lastUuid: string | undefined;

  return {
    push(line: string): void {
      if (line.length === 0) return;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        return;
      }
      const uuid = stringOrUndefined(field(entry, "uuid"));
      if (uuid === undefined || field(entry, "isSidechain") === true) return;
      // A fork copies earlier tool results under new UUIDs. Its source session
      // owns those writes and supplies the cursor for any rewind across the fork.
      const result = field(entry, "forkedFrom") == null ? field(entry, "toolUseResult") : undefined;
      const filePath = stringOrUndefined(field(result, "filePath"));
      entries.set(uuid, {
        parentUuid:
          stringOrUndefined(field(entry, "parentUuid")) ??
          stringOrUndefined(field(entry, "logicalParentUuid")),
        write: filePath !== undefined && isMemoryPath(filePath) ? fileWrite(result) : undefined,
      });
      lastUuid = uuid;
    },
    resolve(input: {
      readonly headUuid: string | undefined;
      readonly cursorUuid: string | null;
    }): ReadonlyArray<ClaudeAutoMemoryRestore> {
      const removed: Array<ClaudeFileWrite> = [];
      const visited = new Set<string>();
      let uuid = input.headUuid ?? lastUuid;
      while (uuid !== undefined && uuid !== input.cursorUuid && !visited.has(uuid)) {
        visited.add(uuid);
        const entry = entries.get(uuid);
        if (entry === undefined) break;
        if (entry.write !== undefined) removed.push(entry.write);
        uuid = entry.parentUuid;
      }
      // Without reaching the cursor the walk cannot tell removed turns from kept ones.
      if (input.cursorUuid !== null && uuid !== input.cursorUuid) return [];
      return finalizeClaudeAutoMemoryRestores(removed);
    },
  };
}

export function claudeAutoMemoryRestores(input: {
  readonly transcriptLines: ReadonlyArray<string>;
  readonly headUuid: string | undefined;
  readonly cursorUuid: string | null;
  readonly isMemoryPath: (filePath: string) => boolean;
}): ReadonlyArray<ClaudeAutoMemoryRestore> {
  const collector = createClaudeAutoMemoryRestoreCollector(input.isMemoryPath);
  for (const line of input.transcriptLines) collector.push(line);
  return collector.resolve({ headUuid: input.headUuid, cursorUuid: input.cursorUuid });
}

function finalizeClaudeAutoMemoryRestores(
  removed: ReadonlyArray<ClaudeFileWrite>,
): ReadonlyArray<ClaudeAutoMemoryRestore> {
  const restores = new Map<string, ClaudeAutoMemoryRestore>();
  // Another session wrote between two removed writes; undo only the removed writes after it.
  const interleaved = new Set<string>();
  for (const write of removed) {
    if (interleaved.has(write.filePath)) continue;
    const newer = restores.get(write.filePath);
    if (
      newer !== undefined &&
      (newer.restore === null ||
        withoutModifiedStamp(newer.restore) !== withoutModifiedStamp(write.after))
    ) {
      interleaved.add(write.filePath);
      continue;
    }
    restores.set(write.filePath, {
      filePath: write.filePath,
      expected: newer?.expected ?? write.after,
      restore: write.before,
    });
  }
  return [...restores.values()];
}
