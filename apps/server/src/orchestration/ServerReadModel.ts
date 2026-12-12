/**
 * Server-internal read model using Maps for O(1) lookups by id.
 *
 * The contracts `OrchestrationReadModel` uses arrays (the wire format for the
 * web client). This module provides a `ServerReadModel` that replaces the
 * `threads` and `projects` arrays with `Map<id, entity>` for fast server-side
 * access, plus a helper to build it from the contracts form.
 */
import type {
  OrchestrationProject,
  OrchestrationReadModel,
  OrchestrationThread,
  ProjectId,
  ThreadId,
} from "@piedpiper/contracts";

export interface ServerReadModel {
  readonly snapshotSequence: number;
  readonly projects: ReadonlyMap<ProjectId, OrchestrationProject>;
  readonly threads: ReadonlyMap<ThreadId, OrchestrationThread>;
  readonly updatedAt: string;
}

export function createEmptyServerReadModel(nowIso: string): ServerReadModel {
  return {
    snapshotSequence: 0,
    projects: new Map(),
    threads: new Map(),
    updatedAt: nowIso,
  };
}

/** Convert a contracts (array-based) read model into the server Map-based form. */
export function fromContractReadModel(model: OrchestrationReadModel): ServerReadModel {
  const projects = new Map<ProjectId, OrchestrationProject>();
  for (const project of model.projects) {
    projects.set(project.id, project);
  }
  const threads = new Map<ThreadId, OrchestrationThread>();
  for (const thread of model.threads) {
    threads.set(thread.id, thread);
  }
  return {
    snapshotSequence: model.snapshotSequence,
    projects,
    threads,
    updatedAt: model.updatedAt,
  };
}

type ThreadMap = ServerReadModel["threads"];
// Most events touch one of a handful of active threads. Keep just those replacements
// alongside the original map. Neither the original nor an earlier snapshot is mutated.
const MAX_THREAD_REPLACEMENTS = 16;

class ThreadReplacements implements ThreadMap {
  constructor(
    readonly base: ThreadMap,
    readonly changes: ThreadMap,
  ) {}

  get size() {
    return this.base.size;
  }
  has(id: ThreadId) {
    return this.base.has(id);
  }
  get(id: ThreadId) {
    return this.changes.get(id) ?? this.base.get(id);
  }
  keys() {
    return this.base.keys();
  }

  *values(): Generator<OrchestrationThread, undefined> {
    for (const row of this.base.values()) yield this.changes.get(row.id) ?? row;
  }

  *entries(): Generator<[ThreadId, OrchestrationThread], undefined> {
    for (const [id, row] of this.base) yield [id, this.changes.get(id) ?? row];
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  forEach(
    callback: (value: OrchestrationThread, key: ThreadId, map: ThreadMap) => void,
    thisArg?: unknown,
  ) {
    for (const [id, row] of this) callback.call(thisArg, row, id, this);
  }
}

/** Replacing an existing key preserves iteration order. New threads use the normal Map insertion path. */
export function replaceReadModelThread(threads: ThreadMap, thread: OrchestrationThread): ThreadMap {
  if (threads.size <= MAX_THREAD_REPLACEMENTS || !threads.has(thread.id)) {
    return new Map(threads).set(thread.id, thread);
  }
  const prior = threads instanceof ThreadReplacements ? threads : null;
  const base = prior?.base ?? threads;
  if (prior && prior.changes.size === MAX_THREAD_REPLACEMENTS && !prior.changes.has(thread.id)) {
    const merged = new Map(base);
    for (const [id, row] of prior.changes) merged.set(id, row);
    return merged.set(thread.id, thread);
  }
  const changes = new Map(prior?.changes);
  changes.set(thread.id, thread);
  return new ThreadReplacements(base, changes);
}
