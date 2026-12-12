import type { ThreadId } from "@piedpiper/contracts";
import type { Thread } from "../types";

interface ThreadIndex {
  readonly ids: readonly ThreadId[];
  readonly positions: ReadonlyMap<string, number>;
}

const indexes = new WeakMap<readonly Thread[], ThreadIndex>();

// The ordered IDs survive content updates. Insertions, deletions and snapshots
// produce new arrays without an index and rebuild on the first lookup.
export function threadIndex(threads: readonly Thread[]): ThreadIndex {
  const cached = indexes.get(threads);
  if (cached) return cached;
  const positions = new Map<string, number>();
  const ids = threads.map((thread, index) => {
    if (!positions.has(thread.id)) positions.set(thread.id, index);
    return thread.id;
  });
  const index = { ids, positions };
  indexes.set(threads, index);
  return index;
}

export function threadById(threads: readonly Thread[], id: string): Thread | undefined {
  const position = threadIndex(threads).positions.get(id);
  return position === undefined ? undefined : threads[position];
}

export function replaceThread(
  threads: readonly Thread[],
  position: number,
  thread: Thread,
): Thread[] {
  const next = threads.slice();
  next[position] = thread;
  const index = indexes.get(threads);
  if (index && index.ids[position] === thread.id) indexes.set(next, index);
  return next;
}
