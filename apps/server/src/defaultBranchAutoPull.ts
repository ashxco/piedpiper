import { realpath } from "node:fs/promises";

import { Clock, Duration, Effect, Layer, Option, ServiceMap } from "effect";

import { GitCore, type GitStatusDetails } from "./git/Services/GitCore";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { getServerSettingsOrDefault } from "./serverSettings";

/** A failed automatic pull is not retried for this long, so status polls do not hammer the remote. */
const AUTO_PULL_FAILURE_BACKOFF_MS = 5 * 60_000;
const AUTO_PULL_STARTUP_CONCURRENCY = 4;

export type AutoPullSkipReason =
  | "not-a-repository"
  | "not-on-default-branch"
  | "no-upstream"
  | "working-tree-changes"
  | "local-commits"
  | "up-to-date";

type AutoPullStatus = Pick<
  GitStatusDetails,
  | "isRepo"
  | "isDefaultBranch"
  | "branch"
  | "hasUpstream"
  | "hasWorkingTreeChanges"
  | "aheadCount"
  | "behindCount"
>;

/** Why a checkout must not be fast-forwarded automatically, or null when it is safe and behind. */
export function autoPullSkipReason(status: AutoPullStatus): AutoPullSkipReason | null {
  if (!status.isRepo) return "not-a-repository";
  if (!status.isDefaultBranch || status.branch === null) return "not-on-default-branch";
  if (!status.hasUpstream) return "no-upstream";
  // Porcelain status counts untracked files here too.
  if (status.hasWorkingTreeChanges) return "working-tree-changes";
  if (status.aheadCount > 0) return "local-commits";
  if (status.behindCount <= 0) return "up-to-date";
  return null;
}

/** "skipped" when the checkout is not safe to fast-forward; "failed" when git ran but HEAD did not move. */
export type AutoPullOutcome = "pulled" | "skipped" | "failed";

// Nobody is at the keyboard for an automatic pull; fail fast instead of opening credential prompts.
const AUTO_PULL_NON_INTERACTIVE_ENV = Object.freeze({
  GCM_INTERACTIVE: "never",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
} satisfies NodeJS.ProcessEnv);

export interface AutoPullOptions {
  /** Status the caller just read; it is re-read before pulling so later edits are not pulled over. */
  readonly knownStatus?: AutoPullStatus;
  /**
   * "network" runs `git pull --ff-only`; "local" fast-forwards to the already fetched upstream ref
   * (for callers whose status read just refreshed it).
   */
  readonly mode?: "network" | "local";
  /** Wait for a slow upstream fetch before reading status; for one-time passes with no later poll. */
  readonly awaitUpstreamFetch?: boolean;
}

/**
 * Fast-forwards a clean, behind default-branch checkout without ever prompting for credentials.
 * Never fails: errors are logged and reported as "failed".
 */
export const fastForwardCleanDefaultBranch = Effect.fn("fastForwardCleanDefaultBranch")(function* (
  cwd: string,
  options?: AutoPullOptions,
) {
  const gitCore = yield* GitCore;
  const knownStatus = options?.knownStatus;
  const mode = options?.mode ?? "network";
  return yield* Effect.gen(function* () {
    const status =
      knownStatus ??
      (yield* gitCore.statusDetails(
        cwd,
        options?.awaitUpstreamFetch ? { awaitUpstreamFetch: true } : undefined,
      ));
    const skipReason = autoPullSkipReason(status);
    if (skipReason !== null) {
      yield* Effect.logDebug("skipped automatic default branch pull", { cwd, reason: skipReason });
      return "skipped" as const;
    }
    // Re-read so a change made since the caller's status does not get pulled over.
    const fresh = knownStatus ? yield* gitCore.statusDetails(cwd) : status;
    const freshSkipReason = autoPullSkipReason(fresh);
    if (freshSkipReason !== null) {
      yield* Effect.logDebug("skipped automatic default branch pull", {
        cwd,
        reason: freshSkipReason,
      });
      return "skipped" as const;
    }
    const readHead = (operation: string) =>
      gitCore
        .execute({ operation, cwd, args: ["rev-parse", "HEAD"] })
        .pipe(Effect.map((result) => result.stdout.trim()));
    const before = yield* readHead("DefaultBranchAutoPull.beforeSha");
    const result = yield* gitCore.execute({
      operation: "DefaultBranchAutoPull.fastForward",
      cwd,
      args: mode === "local" ? ["merge", "--ff-only", "@{upstream}"] : ["pull", "--ff-only"],
      env: AUTO_PULL_NON_INTERACTIVE_ENV,
      allowNonZeroExit: true,
      truncateOutputAtMaxBytes: true,
      // A deadline would kill git mid-checkout (e.g. a slow LFS smudge) and strand a half-updated tree.
      timeoutMs: null,
    });
    const after = yield* readHead("DefaultBranchAutoPull.afterSha");
    if (after !== before) {
      yield* Effect.logInfo("automatically pulled default branch", {
        cwd,
        branch: fresh.branch,
        mode,
      });
      return "pulled" as const;
    }
    yield* Effect.logWarning("automatic default branch pull did not move HEAD", {
      cwd,
      branch: fresh.branch,
      mode,
      exitCode: result.code,
      stderr: result.stderr.trim().slice(0, 2_000),
    });
    return "failed" as const;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("automatic default branch pull failed", { cwd, cause }).pipe(
        Effect.as("failed" as const),
      ),
    ),
  );
});

/**
 * Pulls each distinct workspace root with bounded concurrency; failures are only logged. This pass
 * checks once, so each status read waits for a slow fetch rather than reading the old refs.
 */
export const autoPullWorkspaceRoots = Effect.fn("autoPullWorkspaceRoots")(function* (
  workspaceRoots: ReadonlyArray<string>,
) {
  yield* Effect.forEach(
    [...new Set(workspaceRoots)],
    (cwd) => fastForwardCleanDefaultBranch(cwd, { awaitUpstreamFetch: true }),
    { concurrency: AUTO_PULL_STARTUP_CONCURRENCY, discard: true },
  );
});

/** Startup pass: when the setting is on, pull every active project's main checkout. Never fails. */
export const autoPullProjectsAtStartup = Effect.gen(function* () {
  const settings = yield* getServerSettingsOrDefault;
  if (!settings.autoPullDefaultBranch) return;
  const snapshots = yield* ProjectionSnapshotQuery;
  yield* autoPullWorkspaceRoots(yield* snapshots.listActiveWorkspaceRoots());
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("automatic default branch pull at startup failed", { cause }),
  ),
  Effect.withSpan("server.defaultBranchAutoPull.startup"),
);

export interface DefaultBranchAutoPullShape {
  /**
   * Called with a freshly read status (after the periodic upstream fetch). Pulls when the setting is
   * on, cwd is a project's workspace root and the checkout is clean and behind. Returns true when
   * HEAD moved, so the caller should read status again. Never fails.
   */
  readonly maybePull: (cwd: string, status: AutoPullStatus) => Effect.Effect<boolean>;
  /** True when maybePull may act on cwd, so even a passive status read has to fetch for it. */
  readonly keepsRefsFresh: (cwd: string) => Effect.Effect<boolean>;
  /** Pause automatic fetches after a failed passive status check. */
  readonly recordStatusFailure: (cwd: string) => Effect.Effect<void>;
}

/** Defaults to a no-op so layers and tests that do not provide it never pull. */
export const DefaultBranchAutoPull = ServiceMap.Reference<DefaultBranchAutoPullShape>(
  "piedpiper/DefaultBranchAutoPull",
  {
    defaultValue: () => ({
      maybePull: () => Effect.succeed(false),
      keepsRefsFresh: () => Effect.succeed(false),
      recordStatusFailure: () => Effect.void,
    }),
  },
);

// Project roots are stored resolved but not realpath'd, while status callers pass the realpath.
const CANONICAL_ROOTS_TTL_MS = 60_000;

const canonicalizePath = (value: string) =>
  Effect.promise(() => realpath(value).catch(() => value));

export const makeDefaultBranchAutoPull = Effect.gen(function* () {
  const gitCore = yield* GitCore;
  const snapshots = yield* ProjectionSnapshotQuery;
  const retryAt = new Map<string, number>();
  const isBackingOff = (cwd: string) =>
    Effect.gen(function* () {
      const deadline = retryAt.get(cwd);
      if (deadline === undefined) return false;
      if ((yield* Clock.currentTimeMillis) < deadline) return true;
      retryAt.delete(cwd);
      return false;
    });
  const recordStatusFailure = (cwd: string) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      retryAt.set(cwd, Math.max(retryAt.get(cwd) ?? 0, now + 60_000));
    });
  // Shared, so N worktrees' concurrent status reads start one load, not one each.
  const canonicalRoots = yield* Effect.cachedWithTTL(
    Effect.gen(function* () {
      const roots = yield* Effect.forEach(
        yield* snapshots.listActiveWorkspaceRoots(),
        canonicalizePath,
        { concurrency: AUTO_PULL_STARTUP_CONCURRENCY },
      );
      return new Set(roots) as ReadonlySet<string>;
    }),
    Duration.millis(CANONICAL_ROOTS_TTL_MS),
  );

  const isActiveProjectRoot = Effect.fn("DefaultBranchAutoPull.isActiveProjectRoot")(function* (
    cwd: string,
  ) {
    const exact = yield* snapshots
      .getActiveProjectByWorkspaceRoot(cwd)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(exact) && !exact.value.archivedAt) return true;
    return (yield* canonicalRoots).has(cwd);
  });

  const maybePull: DefaultBranchAutoPullShape["maybePull"] = (cwd, status) =>
    Effect.gen(function* () {
      if (autoPullSkipReason(status) !== null) return false;
      if (yield* isBackingOff(cwd)) return false;
      const settings = yield* getServerSettingsOrDefault;
      if (!settings.autoPullDefaultBranch) return false;
      // Only a project's main checkout: a thread's worktree may be in use by an agent.
      if (!(yield* isActiveProjectRoot(cwd))) return false;
      // The caller's status read just refreshed the upstream ref, so no second fetch is needed.
      const outcome = yield* fastForwardCleanDefaultBranch(cwd, {
        knownStatus: status,
        mode: "local",
      }).pipe(Effect.provideService(GitCore, gitCore));
      if (outcome === "failed")
        retryAt.set(cwd, (yield* Clock.currentTimeMillis) + AUTO_PULL_FAILURE_BACKOFF_MS);
      else retryAt.delete(cwd);
      return outcome === "pulled";
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("automatic default branch pull check failed", { cwd, cause }).pipe(
          Effect.as(false),
        ),
      ),
    );

  const keepsRefsFresh: DefaultBranchAutoPullShape["keepsRefsFresh"] = (cwd) =>
    Effect.gen(function* () {
      const settings = yield* getServerSettingsOrDefault;
      if (!settings.autoPullDefaultBranch) return false;
      if (yield* isBackingOff(cwd)) return false;
      return yield* isActiveProjectRoot(cwd);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("automatic default branch pull check failed", { cwd, cause }).pipe(
          Effect.as(false),
        ),
      ),
    );

  return { maybePull, keepsRefsFresh, recordStatusFailure } satisfies DefaultBranchAutoPullShape;
});

export const DefaultBranchAutoPullLive = Layer.effect(
  DefaultBranchAutoPull,
  makeDefaultBranchAutoPull,
);
