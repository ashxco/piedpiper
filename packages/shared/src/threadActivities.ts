import {
  type OrchestrationThreadActivity,
  THREAD_GOAL_ACTIVITY_KIND,
  THREAD_MODEL_SWITCH_ACTIVITY_KIND,
  THREAD_REASONING_ACTIVITY_KIND,
} from "@piedpiper/contracts";

export const MAX_THREAD_ACTIVITIES = 500;
/** Model-switch dividers get their own, larger window, independent of tool history. */
export const MAX_THREAD_MODEL_SWITCH_ACTIVITIES = 2_000;
/** Thinking blocks get their own window, so they never evict tool rows. */
export const MAX_THREAD_REASONING_ACTIVITIES = 200;

/** Goal rows get a small window of their own, so a long goal run cannot evict its Clear button. */
export const MAX_THREAD_GOAL_ACTIVITIES = 20;

function activityPayloadField(
  activity: { readonly payload?: unknown },
  field: "requestId" | "responseMode" | "held",
): unknown {
  return (activity.payload as Record<string, unknown> | null | undefined)?.[field];
}

function taskIdOf(activity: { readonly payload?: unknown }): unknown {
  return (activity.payload as { readonly taskId?: unknown } | null | undefined)?.taskId;
}

/** Keeps the newest activities per cap; expects `activities` sorted oldest first. */
export function capThreadActivities<
  T extends { readonly kind: string; readonly payload?: unknown },
>(activities: ReadonlyArray<T>): ReadonlyArray<T> {
  if (activities.length <= MAX_THREAD_REASONING_ACTIVITIES) return activities;
  // A resolution closes its request wherever it sorts, as in readUserInputRequestState.
  const resolvedRequestIds = new Set<unknown>();
  for (const activity of activities) {
    if (activity.kind === "user-input.resolved") {
      resolvedRequestIds.add(activityPayloadField(activity, "requestId"));
    }
  }
  let keptOthers = 0;
  let keptSwitches = 0;
  let keptReasoning = 0;
  let keptGoals = 0;
  const kept: T[] = [];
  // Walked newest first, so a start seen before any completion of its id is still running.
  const completedTaskIds = new Set<unknown>();
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index]!;
    if (activity.kind === "task.completed") {
      completedTaskIds.add(taskIdOf(activity));
    } else if (activity.kind === "task.started") {
      const taskId = taskIdOf(activity);
      // A running task's start cannot be recovered: task.progress does not reopen it.
      if (!completedTaskIds.delete(taskId)) {
        kept.push(activity);
        continue;
      }
    }
    // A long turn must not evict an open non-blocking question or an answer waiting for it to settle.
    const isOpenNonBlockingQuestion =
      activity.kind === "user-input.requested" &&
      activityPayloadField(activity, "responseMode") === "message" &&
      !resolvedRequestIds.has(activityPayloadField(activity, "requestId"));
    if (
      (activity.kind === "user-input.resolved" &&
        activityPayloadField(activity, "held") === true) ||
      isOpenNonBlockingQuestion
    ) {
      kept.push(activity);
      continue;
    }
    if (activity.kind === THREAD_MODEL_SWITCH_ACTIVITY_KIND) {
      if (keptSwitches >= MAX_THREAD_MODEL_SWITCH_ACTIVITIES) continue;
      keptSwitches += 1;
    } else if (activity.kind === THREAD_REASONING_ACTIVITY_KIND) {
      if (keptReasoning >= MAX_THREAD_REASONING_ACTIVITIES) continue;
      keptReasoning += 1;
    } else if (activity.kind === THREAD_GOAL_ACTIVITY_KIND) {
      if (keptGoals >= MAX_THREAD_GOAL_ACTIVITIES) continue;
      keptGoals += 1;
    } else {
      if (keptOthers >= MAX_THREAD_ACTIVITIES) continue;
      keptOthers += 1;
    }
    kept.push(activity);
  }
  return kept.length === activities.length ? activities : kept.toReversed();
}

function compareThreadActivities(
  left: OrchestrationThreadActivity,
  right: OrchestrationThreadActivity,
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    if (left.sequence !== right.sequence) {
      return left.sequence - right.sequence;
    }
  } else if (left.sequence !== undefined) {
    return 1;
  } else if (right.sequence !== undefined) {
    return -1;
  }

  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

type Activity = OrchestrationThreadActivity;

// Resolutions and task completions can change which *earlier* rows are pinned.
// Use the full retention pass for histories containing these dependencies.
function windowFor(kind: string) {
  switch (kind) {
    case "user-input.requested":
    case "user-input.resolved":
    case "task.started":
      return null;
    case THREAD_REASONING_ACTIVITY_KIND:
      return "reasoning";
    case THREAD_MODEL_SWITCH_ACTIVITY_KIND:
      return "switches";
    case THREAD_GOAL_ACTIVITY_KIND:
      return "goals";
    default:
      return "other";
  }
}

const limits = {
  reasoning: MAX_THREAD_REASONING_ACTIVITIES,
  switches: MAX_THREAD_MODEL_SWITCH_ACTIVITIES,
  goals: MAX_THREAD_GOAL_ACTIVITIES,
  other: MAX_THREAD_ACTIVITIES,
};

function indexSorted(rows: readonly Activity[]) {
  const ids = new Set<string>();
  const counts = { reasoning: 0, switches: 0, goals: 0, other: 0 };
  let dependent = false;
  for (const row of rows) {
    const bucket = windowFor(row.kind);
    if (ids.has(row.id)) return null;
    if (bucket) counts[bucket]++;
    else dependent = true;
    ids.add(row.id);
  }
  return { ids, counts: dependent ? null : counts };
}

// Only reducer outputs are known to be sorted. Transfer ownership of the index to the
// next immutable array. Replaying from an older snapshot rebuilds its own index.
const indexes = new WeakMap<readonly Activity[], ReturnType<typeof indexSorted>>();

export function appendThreadActivity(rows: readonly Activity[], activity: Activity): Activity[] {
  const index = indexes.get(rows);
  const last = rows.at(-1);
  const bucket = windowFor(activity.kind);
  const ordered = index && (!last || compareThreadActivities(last, activity) <= 0);
  if (ordered) {
    const { ids, counts } = index;
    if ((!bucket || !counts) && !ids.has(activity.id)) {
      // A pinned task or question needs the full retention rules but rows are still sorted.
      const appended = [...rows, activity];
      const kept = capThreadActivities(appended);
      indexes.delete(rows);
      if (kept === appended) {
        ids.add(activity.id);
        indexes.set(appended, { ids, counts: null });
        return appended;
      }
      return indexedCopy(kept);
    }
  }
  if (ordered && index.counts && bucket) {
    const { ids, counts } = index;
    if (last?.id === activity.id && last.kind === activity.kind) {
      // In-progress reasoning blocks replace their own tail many times.
      const next = rows.slice();
      next[next.length - 1] = activity;
      indexes.delete(rows);
      indexes.set(next, index);
      return next;
    }
    // Preserve the full reducer's small-history shortcut, including the first
    // retention pass once a short history with many goals crosses its threshold.
    if (
      !ids.has(activity.id) &&
      !(rows.length === MAX_THREAD_REASONING_ACTIVITIES && counts.goals > limits.goals)
    ) {
      const evict =
        rows.length >= MAX_THREAD_REASONING_ACTIVITIES && counts[bucket] >= limits[bucket];
      let next: Activity[];
      if (evict) {
        const oldest = rows.findIndex((row) => windowFor(row.kind) === bucket);
        ids.delete(rows[oldest]!.id);
        next = rows.slice(1);
        // Rows from the other windows stay in chronological order.
        for (let i = 0; i < oldest; i++) next[i] = rows[i]!;
      } else {
        counts[bucket]++;
        next = rows.slice();
      }
      next.push(activity);
      ids.add(activity.id);
      indexes.delete(rows);
      indexes.set(next, index);
      return next;
    }
  }

  const sorted = [...rows.filter((row) => row.id !== activity.id), activity].toSorted(
    compareThreadActivities,
  );
  return indexedCopy(capThreadActivities(sorted));
}

function indexedCopy(kept: readonly Activity[]): Activity[] {
  const result = kept.slice();
  indexes.set(result, indexSorted(result));
  return result;
}
