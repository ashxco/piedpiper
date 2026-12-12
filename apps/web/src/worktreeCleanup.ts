import { isInWorktree } from "@piedpiper/shared/path";

import type { Thread } from "./types";

function normalizeWorktreePath(path: string | null): string | null {
  const trimmed = path?.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed;
}

export function getOrphanedWorktreePathForThread(
  threads: readonly Thread[],
  threadId: Thread["id"],
  projects: readonly { cwd: string }[] = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = normalizeWorktreePath(targetThread.worktreePath);
  if (!targetWorktreePath) {
    return null;
  }

  const isShared =
    projects.some((project) => isInWorktree(targetWorktreePath, project.cwd)) ||
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath &&
        isInWorktree(targetWorktreePath, thread.worktreePath),
    );

  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}

/** Sidebar label for a worktree-backed thread, or null when the thread uses the project checkout. */
export function formatThreadWorktreeLabel(thread: {
  worktreePath: string | null | undefined;
  branch: string | null | undefined;
}): string | null {
  const worktreePath = thread.worktreePath?.trim();
  if (!worktreePath) return null;
  const displayPath = formatWorktreePathForDisplay(worktreePath);
  return thread.branch ? `Worktree: ${displayPath} (${thread.branch})` : `Worktree: ${displayPath}`;
}
