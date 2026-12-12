import {
  type OrchestrationSessionStatus,
  type ProjectId,
  type ThreadId,
} from "@piedpiper/contracts";

import { type ChatMessage, type Project, type Thread } from "../types";

export const MAX_THREAD_MESSAGES = 2_000;
export const MAX_THREAD_CHECKPOINTS = 500;
export const MAX_THREAD_PROPOSED_PLANS = 200;
export {
  appendThreadActivity,
  capThreadActivities,
  MAX_THREAD_ACTIVITIES,
  MAX_THREAD_GOAL_ACTIVITIES,
  MAX_THREAD_MODEL_SWITCH_ACTIVITIES,
  MAX_THREAD_REASONING_ACTIVITIES,
} from "@piedpiper/shared/threadActivities";

const EMPTY_THREAD_IDS: ThreadId[] = [];

export function updateThread(
  threads: Thread[],
  threadId: ThreadId,
  updater: (t: Thread) => Thread,
): Thread[] {
  let changed = false;
  const next = threads.map((t) => {
    if (t.id !== threadId) return t;
    const updated = updater(t);
    if (updated !== t) changed = true;
    return updated;
  });
  return changed ? next : threads;
}

export function updateProject(
  projects: Project[],
  projectId: ProjectId,
  updater: (project: Project) => Project,
): Project[] {
  let changed = false;
  const next = projects.map((project) => {
    if (project.id !== projectId) {
      return project;
    }
    const updated = updater(project);
    if (updated !== project) {
      changed = true;
    }
    return updated;
  });
  return changed ? next : projects;
}

export function appendThreadIdByProjectId(
  threadIdsByProjectId: Record<string, ThreadId[]>,
  projectId: ProjectId,
  threadId: ThreadId,
): Record<string, ThreadId[]> {
  const existingThreadIds = threadIdsByProjectId[projectId] ?? EMPTY_THREAD_IDS;
  if (existingThreadIds.includes(threadId)) {
    return threadIdsByProjectId;
  }
  return {
    ...threadIdsByProjectId,
    [projectId]: [...existingThreadIds, threadId],
  };
}

export function removeThreadIdByProjectId(
  threadIdsByProjectId: Record<string, ThreadId[]>,
  projectId: ProjectId,
  threadId: ThreadId,
): Record<string, ThreadId[]> {
  const existingThreadIds = threadIdsByProjectId[projectId] ?? EMPTY_THREAD_IDS;
  if (!existingThreadIds.includes(threadId)) {
    return threadIdsByProjectId;
  }
  const nextThreadIds = existingThreadIds.filter(
    (existingThreadId) => existingThreadId !== threadId,
  );
  if (nextThreadIds.length === existingThreadIds.length) {
    return threadIdsByProjectId;
  }
  if (nextThreadIds.length === 0) {
    const nextThreadIdsByProjectId = { ...threadIdsByProjectId };
    delete nextThreadIdsByProjectId[projectId];
    return nextThreadIdsByProjectId;
  }
  return {
    ...threadIdsByProjectId,
    [projectId]: nextThreadIds,
  };
}

export function buildThreadIdsByProjectId(
  threads: ReadonlyArray<Thread>,
): Record<string, ThreadId[]> {
  const threadIdsByProjectId: Record<string, ThreadId[]> = Object.create(null);
  for (const thread of threads) {
    // These buckets belong to this snapshot until we return it.
    (threadIdsByProjectId[thread.projectId] ??= []).push(thread.id);
  }
  return threadIdsByProjectId;
}

/** Mirrors the server projector: the state a still-running turn settles with when its session leaves "running". */
export function settledTurnStateForSessionStatus(
  status: OrchestrationSessionStatus,
): "completed" | "interrupted" | "error" | null {
  switch (status) {
    case "idle":
    case "ready":
      return "completed";
    case "error":
      return "error";
    case "interrupted":
    case "stopped":
      return "interrupted";
    case "starting":
    case "running":
      return null;
  }
}

export function checkpointStatusToLatestTurnState(status: "ready" | "missing" | "error") {
  if (status === "error") {
    return "error" as const;
  }
  if (status === "missing") {
    return "interrupted" as const;
  }
  return "completed" as const;
}

/** Merge a thread.message-sent payload into the message it updates. */
function mergeStreamedMessage(entry: ChatMessage, message: ChatMessage): ChatMessage {
  return {
    ...entry,
    text: message.streaming
      ? `${entry.text}${message.text}`
      : message.text.length > 0
        ? message.text
        : entry.text,
    streaming: message.streaming,
    ...(message.turnId !== undefined ? { turnId: message.turnId } : {}),
    ...(message.streaming
      ? entry.completedAt !== undefined
        ? { completedAt: entry.completedAt }
        : {}
      : message.completedAt !== undefined
        ? { completedAt: message.completedAt }
        : {}),
    ...(message.attachments !== undefined ? { attachments: message.attachments } : {}),
  };
}

/** Upsert a streamed message; the streaming message is almost always the tail. */
export function upsertStreamedMessage(
  messages: ReadonlyArray<ChatMessage>,
  message: ChatMessage,
): ChatMessage[] {
  const lastIndex = messages.length - 1;
  const existingIndex =
    lastIndex >= 0 && messages[lastIndex]?.id === message.id
      ? lastIndex
      : messages.findIndex((entry) => entry.id === message.id);
  if (existingIndex === -1) {
    const appended = [...messages, message];
    return appended.length > MAX_THREAD_MESSAGES ? appended.slice(-MAX_THREAD_MESSAGES) : appended;
  }
  const next = messages.slice();
  next[existingIndex] = mergeStreamedMessage(messages[existingIndex]!, message);
  return next.length > MAX_THREAD_MESSAGES ? next.slice(-MAX_THREAD_MESSAGES) : next;
}

export function readActivityProviderItemId(
  activity: Pick<Thread["activities"][number], "payload">,
): string | null {
  const payload = activity.payload;
  if (!payload || typeof payload !== "object") return null;
  const providerItemId = (payload as Record<string, unknown>).providerItemId;
  return typeof providerItemId === "string" && providerItemId.length > 0 ? providerItemId : null;
}

export function buildLatestTurn(params: {
  previous: Thread["latestTurn"];
  turnId: NonNullable<Thread["latestTurn"]>["turnId"];
  state: NonNullable<Thread["latestTurn"]>["state"];
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  assistantMessageId: NonNullable<Thread["latestTurn"]>["assistantMessageId"];
  sourceProposedPlan?: Thread["pendingSourceProposedPlan"];
}): NonNullable<Thread["latestTurn"]> {
  const resolvedPlan =
    params.previous?.turnId === params.turnId
      ? params.previous.sourceProposedPlan
      : params.sourceProposedPlan;
  const previous = params.previous;
  // Reuse the previous object so per-token streaming updates don't churn latestTurn consumers.
  if (
    previous &&
    previous.turnId === params.turnId &&
    previous.state === params.state &&
    previous.requestedAt === params.requestedAt &&
    previous.startedAt === params.startedAt &&
    previous.completedAt === params.completedAt &&
    previous.assistantMessageId === params.assistantMessageId &&
    previous.sourceProposedPlan === resolvedPlan
  ) {
    return previous;
  }
  return {
    turnId: params.turnId,
    state: params.state,
    requestedAt: params.requestedAt,
    startedAt: params.startedAt,
    completedAt: params.completedAt,
    assistantMessageId: params.assistantMessageId,
    ...(resolvedPlan ? { sourceProposedPlan: resolvedPlan } : {}),
  };
}

export function rebindTurnDiffSummariesForAssistantMessage(
  turnDiffSummaries: ReadonlyArray<Thread["turnDiffSummaries"][number]>,
  turnId: Thread["turnDiffSummaries"][number]["turnId"],
  assistantMessageId: NonNullable<Thread["latestTurn"]>["assistantMessageId"],
): Thread["turnDiffSummaries"] {
  let nextSummaries: Thread["turnDiffSummaries"] | undefined;
  for (let i = 0; i < turnDiffSummaries.length; i++) {
    const summary = turnDiffSummaries[i]!;
    if (summary.turnId !== turnId || summary.assistantMessageId === assistantMessageId) continue;
    nextSummaries ??= turnDiffSummaries.slice();
    nextSummaries[i] = { ...summary, assistantMessageId: assistantMessageId ?? undefined };
  }
  return nextSummaries ?? (turnDiffSummaries as Thread["turnDiffSummaries"]);
}
