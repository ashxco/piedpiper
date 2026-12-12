/**
 * GitCore - Effect service contract for low-level Git operations.
 *
 * Wraps core repository primitives used by higher-level orchestration
 * services and WebSocket routes.
 *
 * @module GitCore
 */
import { ServiceMap } from "effect";
import type { Effect, Scope } from "effect";
import type {
  GitCheckoutInput,
  GitCreateBranchInput,
  GitCreateWorktreeInput,
  GitCreateWorktreeResult,
  GitInitInput,
  GitListBranchesInput,
  GitListBranchesResult,
  GitRemoveWorktreeInput,
  GitStatusInput,
  GitStatusResult,
} from "@piedpiper/contracts";

import type { GitCommandError } from "@piedpiper/contracts";

import type { GitCheckoutProgress } from "../gitCheckoutProgress.ts";

export interface ExecuteGitInput {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  /** `null` disables the timeout (for long-running network commands such as push). */
  readonly timeoutMs?: number | null;
  readonly maxOutputBytes?: number;
  readonly truncateOutputAtMaxBytes?: boolean;
  /** Keeps feeding progress line callbacks after output truncates (for unbounded hook output). */
  readonly keepLineCallbacksAfterTruncation?: boolean;
  readonly progress?: ExecuteGitProgress;
}

export interface ExecuteGitResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export interface GitStatusDetails extends Omit<GitStatusResult, "pr"> {
  upstreamRef: string | null;
  /** The repository's default branch when known; optional so older constructors still type-check. */
  defaultBranch?: string | null;
}

export interface ExecuteGitProgress {
  readonly onStdoutLine?: (line: string) => Effect.Effect<void, never>;
  readonly onStderrLine?: (line: string) => Effect.Effect<void, never>;
}

export interface GitListWorkspaceFilesResult {
  readonly paths: ReadonlyArray<string>;
  readonly truncated: boolean;
}

export interface GitRenameBranchInput {
  cwd: string;
  oldBranch: string;
  newBranch: string;
}

export interface GitRenameBranchResult {
  branch: string;
}

export interface GitFetchPullRequestBranchInput {
  cwd: string;
  prNumber: number;
  branch: string;
}

export interface GitEnsureRemoteInput {
  cwd: string;
  preferredName: string;
  url: string;
}

export interface GitFetchRemoteBranchInput {
  cwd: string;
  remoteName: string;
  remoteBranch: string;
  localBranch: string;
}

export interface GitSetBranchUpstreamInput {
  cwd: string;
  branch: string;
  remoteName: string;
  remoteBranch: string;
}

/**
 * GitCoreShape - Service API for low-level Git repository interactions.
 */
export interface GitStatusDetailsOptions {
  /** Fail with "Git index is locked" instead of running status while index.lock exists (polling only). */
  readonly failWhenIndexLocked?: boolean | undefined;
  /** Read local refs without contacting the remote (passive polls). */
  readonly skipUpstreamRefresh?: boolean | undefined;
  /**
   * Wait for a running upstream fetch instead of reading the last fetched refs after a short wait.
   * For one-time readers, such as the startup automatic pull, that have no later poll to see a slow
   * fetch land. The fetch keeps its own time limit.
   */
  readonly awaitUpstreamFetch?: boolean | undefined;
}

export interface GitCoreShape {
  /**
   * Execute a raw Git command.
   */
  readonly execute: (input: ExecuteGitInput) => Effect.Effect<ExecuteGitResult, GitCommandError>;

  /**
   * Read Git status for a repository.
   */
  readonly status: (input: GitStatusInput) => Effect.Effect<GitStatusResult, GitCommandError>;

  /** Only local refs, for searches that need no working-tree or ahead/behind data. */
  readonly checkoutRefs: (cwd: string) => Effect.Effect<
    {
      branch: string;
      upstreamRef: string | null;
      defaultBranch: string | null;
    } | null,
    GitCommandError
  >;

  /**
   * Read detailed working tree / branch status for a repository.
   */
  readonly statusDetails: (
    cwd: string,
    options?: GitStatusDetailsOptions,
  ) => Effect.Effect<GitStatusDetails, GitCommandError>;

  /**
   * Read a Git config value from the local repository.
   */
  readonly readConfigValue: (
    cwd: string,
    key: string,
  ) => Effect.Effect<string | null, GitCommandError>;

  /**
   * Determine whether the provided cwd is inside a git work tree.
   */
  readonly isInsideWorkTree: (cwd: string) => Effect.Effect<boolean, GitCommandError>;

  /**
   * List tracked and untracked workspace file paths relative to cwd.
   */
  readonly listWorkspaceFiles: (
    cwd: string,
  ) => Effect.Effect<GitListWorkspaceFilesResult, GitCommandError>;

  /**
   * Remove gitignored paths from a relative path list.
   */
  readonly filterIgnoredPaths: (
    cwd: string,
    relativePaths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, GitCommandError>;

  /**
   * List local + remote branches and branch metadata.
   */
  readonly listBranches: (
    input: GitListBranchesInput,
  ) => Effect.Effect<GitListBranchesResult, GitCommandError>;

  /**
   * Create a worktree and branch from a base branch.
   */
  readonly createWorktree: (
    input: GitCreateWorktreeInput,
    options?: {
      readonly onCheckoutProgress?: (progress: GitCheckoutProgress) => Effect.Effect<void, never>;
    },
  ) => Effect.Effect<GitCreateWorktreeResult, GitCommandError>;

  /**
   * Materialize a GitHub pull request head as a local branch without switching checkout.
   */
  readonly fetchPullRequestBranch: (
    input: GitFetchPullRequestBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Ensure a named remote exists for the provided URL, returning the reused or created remote name.
   */
  readonly ensureRemote: (input: GitEnsureRemoteInput) => Effect.Effect<string, GitCommandError>;

  /**
   * Fetch a remote branch into a local branch without checkout.
   */
  readonly fetchRemoteBranch: (
    input: GitFetchRemoteBranchInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Set the upstream tracking branch for a local branch.
   */
  readonly setBranchUpstream: (
    input: GitSetBranchUpstreamInput,
  ) => Effect.Effect<void, GitCommandError>;

  /**
   * Remove an existing worktree.
   */
  readonly removeWorktree: (input: GitRemoveWorktreeInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Rename an existing local branch.
   */
  readonly renameBranch: (
    input: GitRenameBranchInput,
  ) => Effect.Effect<GitRenameBranchResult, GitCommandError>;

  /**
   * Create a local branch from HEAD.
   */
  readonly createBranch: (input: GitCreateBranchInput) => Effect.Effect<void, GitCommandError>;

  /**
   * Checkout an existing branch and refresh its upstream metadata in background.
   */
  readonly checkoutBranch: (
    input: GitCheckoutInput,
  ) => Effect.Effect<void, GitCommandError, Scope.Scope>;

  /**
   * Initialize a repository in the provided directory.
   */
  readonly initRepo: (input: GitInitInput) => Effect.Effect<void, GitCommandError>;
}

/**
 * GitCore - Service tag for low-level Git repository operations.
 */
export class GitCore extends ServiceMap.Service<GitCore, GitCoreShape>()(
  "piedpiper/git/Services/GitCore",
) {}
