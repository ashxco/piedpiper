import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, FileSystem, Layer, PlatformError, Scope } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { GitCommandError, GitHubCliError } from "@piedpiper/contracts";
import { type GitManagerShape } from "../Services/GitManager.ts";
import {
  type GitHubCliShape,
  type GitHubPullRequestSummary,
  GitHubCli,
} from "../Services/GitHubCli.ts";
import { GitCoreLive } from "./GitCore.ts";
import { preRefreshRef } from "./GitManagerPullRequestRefresh.ts";
import { GitCore, type GitStatusDetailsOptions } from "../Services/GitCore.ts";
import {
  ghSelectorMatchesRepository,
  makeGitManager,
  parseGhRepositorySelector,
  parseGhRepositorySelectorHost,
  prLookupFailureTtl,
  publishedRemoteName,
  pullRequestHost,
} from "./GitManager.ts";
import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  DefaultBranchAutoPull,
  type DefaultBranchAutoPullShape,
} from "../../defaultBranchAutoPull.ts";

interface FakeGhScenario {
  prListSequence?: string[];
  prListByHeadSelector?: Record<string, string>;
  prListSequenceByHeadSelector?: Record<string, string[]>;
  pullRequest?: {
    number: number;
    title: string;
    url: string;
    baseRefName: string;
    headRefName: string;
    headRefOid?: string;
    state?: "open" | "closed" | "merged";
    isCrossRepository?: boolean;
    headRepositoryNameWithOwner?: string | null;
    headRepositoryOwnerLogin?: string | null;
  };
  repositoryCloneUrls?: Record<string, { url: string; sshUrl: string }>;
  failWith?: GitHubCliError;
  /** The first `pr list` call waits for this before answering. */
  prListGate?: Effect.Effect<void>;
}

type FakePullRequest = NonNullable<FakeGhScenario["pullRequest"]>;

function runGitSyncForFakeGh(cwd: string, args: readonly string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  if (result.status === 0) {
    return;
  }
  throw new GitHubCliError({
    operation: "execute",
    detail: `Failed to simulate gh checkout with git ${args.join(" ")}: ${result.stderr?.trim() || "unknown error"}`,
  });
}

function isGitHubCliError(error: unknown): error is GitHubCliError {
  return (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error as { _tag?: unknown })._tag === "GitHubCliError"
  );
}

function makeTempDir(
  prefix: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });
}

function runGit(
  cwd: string,
  args: readonly string[],
  allowNonZeroExit = false,
): Effect.Effect<
  { readonly code: number; readonly stdout: string; readonly stderr: string },
  GitCommandError,
  GitCore
> {
  return Effect.gen(function* () {
    const gitCore = yield* GitCore;
    return yield* gitCore.execute({
      operation: "GitManager.test.runGit",
      cwd,
      args,
      allowNonZeroExit,
    });
  });
}

// Keeps status's background fetch on the local bare repo while config still shows the GitHub URL.
function configureVisibleRemoteUrlWithLocalRewrite(
  cwd: string,
  remote: string,
  visibleUrl: string,
  localPath: string,
): Effect.Effect<void, GitCommandError, GitCore> {
  return Effect.gen(function* () {
    yield* runGit(cwd, ["config", `remote.${remote}.url`, visibleUrl]);
    yield* runGit(cwd, ["config", `url.${localPath}.insteadOf`, visibleUrl]);
  });
}

function initRepo(
  cwd: string,
): Effect.Effect<
  void,
  PlatformError.PlatformError | GitCommandError,
  FileSystem.FileSystem | Scope.Scope | GitCore
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* runGit(cwd, ["init", "--initial-branch=main"]);
    yield* runGit(cwd, ["config", "user.email", "test@example.com"]);
    yield* runGit(cwd, ["config", "user.name", "Test User"]);
    // Reset core.hooksPath to the per-repo default. Without this, a user's
    // global core.hooksPath (common for managed dotfile setups) makes git
    // ignore the hooks the test writes into .git/hooks/, and the
    // commit-hook progress test silently never executes its pre-commit hook.
    yield* runGit(cwd, ["config", "core.hooksPath", path.join(cwd, ".git", "hooks")]);
    yield* fs.writeFileString(path.join(cwd, "README.md"), "hello\n");
    yield* runGit(cwd, ["add", "README.md"]);
    yield* runGit(cwd, ["commit", "-m", "Initial commit"]);
  });
}

function createBareRemote(): Effect.Effect<
  string,
  PlatformError.PlatformError | GitCommandError,
  FileSystem.FileSystem | Scope.Scope | GitCore
> {
  return Effect.gen(function* () {
    const remoteDir = yield* makeTempDir("piedpiper-git-remote-");
    yield* runGit(remoteDir, ["init", "--bare"]);
    return remoteDir;
  });
}

function configureRemote(
  cwd: string,
  remoteName: string,
  remotePath: string,
  fetchNamespace: string,
): Effect.Effect<void, GitCommandError, GitCore> {
  return Effect.gen(function* () {
    yield* runGit(cwd, ["config", `remote.${remoteName}.url`, remotePath]);
    yield* runGit(cwd, [
      "config",
      "--replace-all",
      `remote.${remoteName}.fetch`,
      `+refs/heads/*:refs/remotes/${fetchNamespace}/*`,
    ]);
  });
}

function createGitHubCliWithFakeGh(scenario: FakeGhScenario = {}): {
  service: GitHubCliShape;
  ghCalls: string[];
} {
  const prListQueue = [...(scenario.prListSequence ?? [])];
  const prListQueueByHeadSelector = new Map(
    Object.entries(scenario.prListSequenceByHeadSelector ?? {}).map(([headSelector, values]) => [
      headSelector,
      [...values],
    ]),
  );
  const ghCalls: string[] = [];

  const execute: GitHubCliShape["execute"] = (input) => {
    const args = [...input.args];
    ghCalls.push(args.join(" "));

    if (scenario.failWith) {
      return Effect.fail(scenario.failWith);
    }

    if (args[0] === "pr" && args[1] === "list") {
      const headSelectorIndex = args.findIndex((value) => value === "--head");
      const headSelector =
        headSelectorIndex >= 0 && headSelectorIndex < args.length - 1
          ? args[headSelectorIndex + 1]
          : undefined;
      const mappedQueue =
        typeof headSelector === "string"
          ? prListQueueByHeadSelector.get(headSelector)?.shift()
          : undefined;
      const mappedStdout =
        typeof headSelector === "string"
          ? scenario.prListByHeadSelector?.[headSelector]
          : undefined;
      const stdout = (mappedQueue ?? mappedStdout ?? prListQueue.shift() ?? "[]") + "\n";
      const gate = scenario.prListGate ?? Effect.void;
      delete scenario.prListGate;
      return gate.pipe(
        Effect.as({
          stdout,
          stderr: "",
          code: 0,
          signal: null,
          timedOut: false,
        }),
      );
    }

    if (args[0] === "pr" && args[1] === "view") {
      const pullRequest: FakePullRequest = scenario.pullRequest ?? {
        number: 101,
        title: "Pull request",
        url: "https://github.com/user/repo/pull/101",
        baseRefName: "main",
        headRefName: "feature/pull-request",
        state: "open",
      };
      return Effect.succeed({
        stdout:
          JSON.stringify({
            ...pullRequest,
            ...(pullRequest.headRepositoryNameWithOwner
              ? {
                  headRepository: {
                    nameWithOwner: pullRequest.headRepositoryNameWithOwner,
                  },
                }
              : {}),
            ...(pullRequest.headRepositoryOwnerLogin
              ? {
                  headRepositoryOwner: {
                    login: pullRequest.headRepositoryOwnerLogin,
                  },
                }
              : {}),
          }) + "\n",
        stderr: "",
        code: 0,
        signal: null,
        timedOut: false,
      });
    }

    if (args[0] === "pr" && args[1] === "checkout") {
      return Effect.try({
        try: () => {
          const headBranch = scenario.pullRequest?.headRefName;
          if (headBranch) {
            const existingBranch = spawnSync(
              "git",
              ["show-ref", "--verify", "--quiet", `refs/heads/${headBranch}`],
              {
                cwd: input.cwd,
                encoding: "utf8",
              },
            );
            if (existingBranch.status === 0) {
              runGitSyncForFakeGh(input.cwd, ["checkout", headBranch]);
            } else {
              runGitSyncForFakeGh(input.cwd, ["checkout", "-b", headBranch]);
            }
          }
          return {
            stdout: "",
            stderr: "",
            code: 0,
            signal: null,
            timedOut: false,
          };
        },
        catch: (error) =>
          isGitHubCliError(error)
            ? error
            : new GitHubCliError({
                operation: "execute",
                detail:
                  error instanceof Error
                    ? `Failed to simulate gh checkout: ${error.message}`
                    : "Failed to simulate gh checkout.",
              }),
      });
    }

    if (args[0] === "repo" && args[1] === "view") {
      // A host-qualified `HOST/OWNER/REPO` resolves the same scenario entry as `OWNER/REPO`.
      const repository = args[2]?.split("/").slice(-2).join("/");
      if (typeof repository === "string" && args.includes("nameWithOwner,url,sshUrl")) {
        const cloneUrls = scenario.repositoryCloneUrls?.[repository];
        if (!cloneUrls) {
          return Effect.fail(
            new GitHubCliError({
              operation: "execute",
              detail: `Unexpected repository lookup: ${repository}`,
            }),
          );
        }
        return Effect.succeed({
          stdout:
            JSON.stringify({
              nameWithOwner: repository,
              url: cloneUrls.url,
              sshUrl: cloneUrls.sshUrl,
            }) + "\n",
          stderr: "",
          code: 0,
          signal: null,
          timedOut: false,
        });
      }
    }

    return Effect.fail(
      new GitHubCliError({
        operation: "execute",
        detail: `Unexpected gh command: ${args.join(" ")}`,
      }),
    );
  };

  return {
    service: {
      execute,
      getPullRequest: (input) =>
        execute({
          cwd: input.cwd,
          args: [
            "pr",
            "view",
            input.reference,
            "--json",
            "number,title,url,baseRefName,headRefName,state,mergedAt,isDraft,isCrossRepository,headRepository,headRepositoryOwner",
          ],
        }).pipe(Effect.map((result) => JSON.parse(result.stdout) as GitHubPullRequestSummary)),
      getRepositoryCloneUrls: (input) =>
        execute({
          cwd: input.cwd,
          args: [
            "repo",
            "view",
            input.host ? `${input.host}/${input.repository}` : input.repository,
            "--json",
            "nameWithOwner,url,sshUrl",
          ],
        }).pipe(Effect.map((result) => JSON.parse(result.stdout))),
      checkoutPullRequest: (input) =>
        execute({
          cwd: input.cwd,
          args: ["pr", "checkout", input.reference],
        }).pipe(Effect.asVoid),
    },
    ghCalls,
  };
}

function resolvePullRequest(manager: GitManagerShape, input: { cwd: string; reference: string }) {
  return manager.resolvePullRequest(input);
}

function preparePullRequestThread(
  manager: GitManagerShape,
  input: { cwd: string; reference: string; mode: "local" | "worktree" },
) {
  return manager.preparePullRequestThread(input);
}

function makeManager(input?: {
  ghScenario?: FakeGhScenario;
  /** Collects every key GitManager reads through GitCore.readConfigValue. */
  configReads?: string[];
  /** Counts GitCore.statusDetails calls. */
  statusDetailsCalls?: { count: number };
  /** Collects the options of every GitCore.statusDetails call. */
  statusDetailsOptions?: Array<GitStatusDetailsOptions | undefined>;
  autoPull?: Partial<DefaultBranchAutoPullShape>;
  /** Runs before every GitCore.execute call GitManager makes. */
  beforeGitExecute?: (args: ReadonlyArray<string>) => void;
}) {
  const { service: gitHubCli, ghCalls } = createGitHubCliWithFakeGh(input?.ghScenario);
  const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "piedpiper-git-manager-test-",
  });

  const serverSettingsLayer = ServerSettingsService.layerTest();

  const baseGitCoreLayer = GitCoreLive.pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(ServerConfigLayer),
  );
  const configReads = input?.configReads;
  const statusDetailsCalls = input?.statusDetailsCalls;
  const statusDetailsOptions = input?.statusDetailsOptions;
  const beforeGitExecute = input?.beforeGitExecute;
  const gitCoreLayer =
    configReads === undefined &&
    statusDetailsCalls === undefined &&
    statusDetailsOptions === undefined &&
    beforeGitExecute === undefined
      ? baseGitCoreLayer
      : Layer.effect(
          GitCore,
          Effect.gen(function* () {
            const core = yield* GitCore;
            return {
              ...core,
              readConfigValue: (cwd: string, key: string) => {
                configReads?.push(key);
                return core.readConfigValue(cwd, key);
              },
              execute: (executeInput) => {
                // Remote URLs are read with `config --get-all` to take the first of several.
                const [command, flag, key] = executeInput.args;
                if (command === "config" && flag === "--get-all" && key !== undefined) {
                  configReads?.push(key);
                }
                beforeGitExecute?.(executeInput.args);
                return core.execute(executeInput);
              },
              statusDetails: (cwd, options) => {
                if (statusDetailsCalls) statusDetailsCalls.count += 1;
                statusDetailsOptions?.push(options);
                return core.statusDetails(cwd, options);
              },
            } satisfies typeof core;
          }),
        ).pipe(Layer.provideMerge(baseGitCoreLayer));

  const managerLayer = Layer.mergeAll(
    Layer.succeed(GitHubCli, gitHubCli),
    gitCoreLayer,
    serverSettingsLayer,
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const autoPull = input?.autoPull;
  return makeGitManager().pipe(
    (effect) =>
      autoPull === undefined
        ? effect
        : Effect.provideService(effect, DefaultBranchAutoPull, {
            maybePull: () => Effect.succeed(false),
            recordStatusFailure: () => Effect.void,
            keepsRefsFresh: () => Effect.succeed(false),
            ...autoPull,
          }),
    Effect.provide(managerLayer),
    Effect.map((manager) => ({ manager, ghCalls })),
  );
}

const GitManagerTestLayer = GitCoreLive.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "piedpiper-git-manager-test-" })),
  Layer.provideMerge(NodeServices.layer),
);

const lastKnownPrJson = (number: number, headRefName: string) =>
  JSON.stringify([
    {
      number,
      title: "Last known PR",
      url: `https://github.com/user/repo/pull/${number}`,
      baseRefName: "main",
      headRefName,
    },
  ]);

it.layer(GitManagerTestLayer)("GitManager", (it) => {
  it.effect("status includes PR metadata when branch already has an open PR", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-open-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-open-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 13,
                title: "Existing PR",
                url: "https://github.com/user/repo/pull/13",
                baseRefName: "main",
                headRefName: "feature/status-open-pr",
              },
            ]),
          ],
        },
      });

      // PR search reads refs even while a writer holds the index lock.
      const fs = yield* FileSystem.FileSystem;
      const lock = path.join(repoDir, ".git", "index.lock");
      yield* fs.writeFileString(lock, "");
      const summary = yield* manager.pullRequestStatus({ cwd: repoDir });
      yield* fs.remove(lock);
      expect(summary.branch).toBe("feature/status-open-pr");
      expect(summary.pr?.number).toBe(13);
      const status = yield* manager.status({ cwd: repoDir });
      expect(status.isRepo).toBe(true);
      expect(status.hasOriginRemote).toBe(true);
      expect(status.isDefaultBranch).toBe(false);
      expect(status.branch).toBe("feature/status-open-pr");
      expect(status.pr).toEqual({
        number: 13,
        title: "Existing PR",
        url: "https://github.com/user/repo/pull/13",
        baseBranch: "main",
        headBranch: "feature/status-open-pr",
        state: "open",
      });
    }),
  );

  it.effect("status marks a draft PR as a draft", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-draft-pr"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-draft-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 14,
                title: "Draft PR",
                url: "https://github.com/user/repo/pull/14",
                baseRefName: "main",
                headRefName: "feature/status-draft-pr",
                state: "OPEN",
                isDraft: true,
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.pr).toEqual({
        number: 14,
        title: "Draft PR",
        url: "https://github.com/user/repo/pull/14",
        baseBranch: "main",
        headBranch: "feature/status-draft-pr",
        state: "open",
        isDraft: true,
      });
    }),
  );

  it.effect("status returns an explicit non-repo result for non-git directories", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTempDir("piedpiper-git-manager-non-repo-");
      const { manager } = yield* makeManager();

      const status = yield* manager.status({ cwd });

      expect(status).toEqual({
        isRepo: false,
        hasOriginRemote: false,
        isDefaultBranch: false,
        branch: null,
        hasWorkingTreeChanges: false,
        workingTree: {
          files: [],
          insertions: 0,
          deletions: 0,
        },
        hasUpstream: false,
        aheadCount: 0,
        behindCount: 0,
        pr: null,
      });
    }),
  );

  it.effect("status re-reads git status after an automatic default branch pull", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-autopull-");
      yield* initRepo(repoDir);
      const statusDetailsCalls = { count: 0 };
      const pulledCwds: string[] = [];
      const { manager } = yield* makeManager({
        statusDetailsCalls,
        autoPull: {
          maybePull: (cwd) =>
            Effect.sync(() => {
              pulledCwds.push(cwd);
              // Stands in for the pull changing the checkout after the first read.
              fs.writeFileSync(path.join(repoDir, "pulled.txt"), "pulled\n");
              return true;
            }),
        },
      });

      const status = yield* manager.status({ cwd: repoDir });

      expect(pulledCwds).toHaveLength(1);
      expect(statusDetailsCalls.count).toBe(2);
      expect(status.hasWorkingTreeChanges).toBe(true);
    }),
  );

  it.effect("a passive status read skips the upstream refresh and still returns the PR", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/passive"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/passive"]);
      const statusDetailsOptions: Array<GitStatusDetailsOptions | undefined> = [];
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: { prListSequence: [lastKnownPrJson(7, "feature/passive")] },
        statusDetailsOptions,
        autoPull: {},
      });

      const status = yield* manager.status({ cwd: repoDir, refreshUpstream: false });

      expect(status.pr?.number).toBe(7);
      expect(ghCalls.some((call) => call.startsWith("pr list "))).toBe(true);
      expect(statusDetailsOptions).toEqual([
        { failWhenIndexLocked: true, skipUpstreamRefresh: true },
      ]);
    }),
  );

  it.effect("a normal status read after a passive one still refreshes the upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-active-");
      yield* initRepo(repoDir);
      const statusDetailsOptions: Array<GitStatusDetailsOptions | undefined> = [];
      const { manager } = yield* makeManager({ statusDetailsOptions, autoPull: {} });

      yield* manager.status({ cwd: repoDir, refreshUpstream: false });
      // A repeat inside the cache lifetime reuses the passive entry.
      yield* manager.status({ cwd: repoDir, refreshUpstream: false });
      yield* manager.status({ cwd: repoDir });

      expect(statusDetailsOptions.map((options) => options?.skipUpstreamRefresh)).toEqual([
        true,
        false,
      ]);
    }),
  );

  it.effect("concurrent passive and normal reads do not share a result", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-concurrent-");
      yield* initRepo(repoDir);
      const statusDetailsOptions: Array<GitStatusDetailsOptions | undefined> = [];
      const { manager } = yield* makeManager({ statusDetailsOptions, autoPull: {} });

      yield* Effect.all(
        [
          manager.status({ cwd: repoDir, refreshUpstream: false }),
          manager.status({ cwd: repoDir }),
        ],
        { concurrency: "unbounded" },
      );

      expect(
        statusDetailsOptions.map((options) => options?.skipUpstreamRefresh).toSorted(),
      ).toEqual([false, true]);
    }),
  );

  it.effect("concurrent passive reads of one checkout share a single read", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-shared-");
      yield* initRepo(repoDir);
      const statusDetailsCalls = { count: 0 };
      const { manager } = yield* makeManager({ statusDetailsCalls, autoPull: {} });

      const results = yield* Effect.all(
        Array.from({ length: 5 }, () => manager.status({ cwd: repoDir, refreshUpstream: false })),
        { concurrency: "unbounded" },
      );

      expect(statusDetailsCalls.count).toBe(1);
      expect(new Set(results.map((result) => result.branch)).size).toBe(1);
    }),
  );

  it.effect("invalidating status clears passive and normal entries", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-invalidate-");
      yield* initRepo(repoDir);
      const statusDetailsCalls = { count: 0 };
      const { manager } = yield* makeManager({ statusDetailsCalls, autoPull: {} });

      yield* manager.status({ cwd: repoDir, refreshUpstream: false });
      yield* manager.status({ cwd: repoDir });
      expect(statusDetailsCalls.count).toBe(2);

      yield* manager.refreshMissingPullRequest({ cwd: repoDir });
      yield* manager.status({ cwd: repoDir, refreshUpstream: false });
      yield* manager.status({ cwd: repoDir });
      expect(statusDetailsCalls.count).toBe(4);
    }),
  );

  it.effect("a passive status read keeps fetching where auto-pull needs fresh refs", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-passive-autopull-");
      yield* initRepo(repoDir);
      const statusDetailsOptions: Array<GitStatusDetailsOptions | undefined> = [];
      const askedCwds: string[] = [];
      const { manager } = yield* makeManager({
        statusDetailsOptions,
        autoPull: {
          keepsRefsFresh: (cwd) =>
            Effect.sync(() => {
              askedCwds.push(cwd);
              return true;
            }),
        },
      });

      yield* manager.status({ cwd: repoDir, refreshUpstream: false });

      expect(askedCwds).toEqual([fs.realpathSync(repoDir)]);
      expect(statusDetailsOptions.map((options) => options?.skipUpstreamRefresh)).toEqual([false]);
    }),
  );

  it.effect("status skips the automatic pull for non-git directories", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTempDir("piedpiper-git-manager-autopull-non-repo-");
      let pullCalls = 0;
      const { manager } = yield* makeManager({
        autoPull: {
          maybePull: () =>
            Effect.sync(() => {
              pullCalls += 1;
              return true;
            }),
        },
      });

      const status = yield* manager.status({ cwd });

      expect(status.isRepo).toBe(false);
      expect(pullCalls).toBe(0);
    }),
  );

  it.effect("status returns an explicit non-repo result for deleted directories", () =>
    Effect.gen(function* () {
      const rootDir = yield* makeTempDir("piedpiper-git-manager-deleted-");
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = path.join(rootDir, "deleted-repo");
      yield* fileSystem.makeDirectory(cwd, { recursive: true });
      yield* fileSystem.remove(cwd, { recursive: true });
      const { manager } = yield* makeManager();

      const status = yield* manager.status({ cwd });

      expect(status).toEqual({
        isRepo: false,
        hasOriginRemote: false,
        isDefaultBranch: false,
        branch: null,
        hasWorkingTreeChanges: false,
        workingTree: { files: [], insertions: 0, deletions: 0 },
        hasUpstream: false,
        aheadCount: 0,
        behindCount: 0,
        pr: null,
      });
    }),
  );

  it.effect("status briefly caches repeated lookups for the same cwd", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-cache"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-cache"]);

      const existingPr = {
        number: 113,
        title: "Cached PR",
        url: "https://github.com/user/repo/pull/113",
        baseRefName: "main",
        headRefName: "feature/status-cache",
      };
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [JSON.stringify([existingPr]), JSON.stringify([existingPr])],
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      const second = yield* manager.status({ cwd: repoDir });

      expect(first.pr?.number).toBe(113);
      expect(second.pr?.number).toBe(113);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(1);
    }),
  );

  it.effect("status keeps the PR lookup cached across status cache expiry", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-pr-cache"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-pr-cache"]);

      const existingPr = {
        number: 114,
        title: "Cached PR",
        url: "https://github.com/user/repo/pull/114",
        baseRefName: "main",
        headRefName: "feature/status-pr-cache",
      };
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListByHeadSelector: { "feature/status-pr-cache": JSON.stringify([existingPr]) },
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      yield* TestClock.adjust(Duration.millis(1_100));
      const second = yield* manager.status({ cwd: repoDir });

      expect(first.pr?.number).toBe(114);
      expect(second.pr?.number).toBe(114);
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(1);
    }),
  );

  it.effect("status keeps the last known PR when a later lookup fails", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-pr-fallback"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-pr-fallback"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 115,
                title: "Known PR",
                url: "https://github.com/user/repo/pull/115",
                baseRefName: "main",
                headRefName: "feature/status-pr-fallback",
              },
            ]),
            "not json",
          ],
        },
      });

      const first = yield* manager.status({ cwd: repoDir });
      expect(first.pr?.number).toBe(115);

      // Expire the status and PR lookup caches, forcing a fresh (failing) lookup.
      yield* TestClock.adjust(Duration.seconds(121));
      const prListCallsBefore = ghCalls.filter((call) => call.startsWith("pr list ")).length;
      const second = yield* manager.status({ cwd: repoDir });

      expect(ghCalls.filter((call) => call.startsWith("pr list ")).length).toBeGreaterThan(
        prListCallsBefore,
      );
      expect(second.pr?.number).toBe(115);
    }),
  );

  const failGhLookups = (scenario: FakeGhScenario) => {
    scenario.failWith = new GitHubCliError({
      operation: "execute",
      detail: "API rate limit exceeded",
    });
  };
  // Expires both the 1s status cache and the 2m PR lookup cache so the next status re-runs `gh`.
  const expirePrLookupCache = TestClock.adjust(Duration.seconds(121));

  it.effect(
    "status does not reuse a stale PR after the branch is retargeted to a different upstream",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-retarget"]);
        yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-retarget"]);

        const ghScenario: FakeGhScenario = {
          prListSequence: [lastKnownPrJson(216, "feature/pr-retarget")],
        };
        const { manager } = yield* makeManager({ ghScenario });
        expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(216);

        yield* runGit(repoDir, ["remote", "add", "fork", yield* createBareRemote()]);
        yield* runGit(repoDir, ["push", "-u", "fork", "feature/pr-retarget"]);
        failGhLookups(ghScenario);
        yield* expirePrLookupCache;

        expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      }),
  );

  it.effect("status keeps the last known PR when the branch gains its first upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-first-upstream"]);
      yield* runGit(repoDir, ["push", "origin", "feature/pr-first-upstream"]);

      const ghScenario: FakeGhScenario = {
        prListSequence: [lastKnownPrJson(217, "feature/pr-first-upstream")],
      };
      const { manager } = yield* makeManager({ ghScenario });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(217);

      yield* runGit(repoDir, ["branch", "--set-upstream-to=origin/feature/pr-first-upstream"]);
      failGhLookups(ghScenario);
      yield* expirePrLookupCache;

      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(217);
    }),
  );

  it.effect("status keeps the last known PR when the current remote URL can't be resolved", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-config-hiccup"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-config-hiccup"]);

      const ghScenario: FakeGhScenario = {
        prListSequence: [lastKnownPrJson(221, "feature/pr-config-hiccup")],
      };
      const { manager } = yield* makeManager({ ghScenario });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(221);

      // A failed `remote.origin.url` read looks like a missing key; tracking refs stay intact.
      yield* runGit(repoDir, ["config", "--unset", "remote.origin.url"]);
      failGhLookups(ghScenario);
      yield* expirePrLookupCache;

      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(221);
    }),
  );

  it.effect("status reads the origin remote URL once when the branch tracks origin", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-origin-once"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-origin-once"]);

      const configReads: string[] = [];
      const { manager } = yield* makeManager({
        ghScenario: { prListSequence: [lastKnownPrJson(222, "feature/pr-origin-once")] },
        configReads,
      });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(222);
      expect(configReads.filter((key) => key === "remote.origin.url")).toHaveLength(1);
    }),
  );

  it.effect("status drops the last known PR when the tracked remote is repointed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-repointed"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-repointed"]);

      const ghScenario: FakeGhScenario = {
        prListSequence: [lastKnownPrJson(218, "feature/pr-repointed")],
      };
      const { manager } = yield* makeManager({ ghScenario });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(218);

      const replacementRemoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["push", replacementRemoteDir, "feature/pr-repointed"]);
      yield* runGit(repoDir, ["remote", "set-url", "origin", replacementRemoteDir]);
      failGhLookups(ghScenario);
      yield* expirePrLookupCache;

      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
    }),
  );

  it.effect(
    "status drops the last known PR when the branch moves to another GitHub host with the same owner/repo",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-other-host"]);
        const originDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", "https://github.com/acme/app.git"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "origin",
          "https://github.com/acme/app.git",
          originDir,
        );
        yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-other-host"]);

        const ghScenario: FakeGhScenario = {
          prListSequence: [lastKnownPrJson(219, "feature/pr-other-host")],
        };
        const { manager } = yield* makeManager({ ghScenario });
        expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(219);

        const mirrorDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "mirror", "git@github.acme.corp:acme/app.git"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "mirror",
          "git@github.acme.corp:acme/app.git",
          mirrorDir,
        );
        yield* runGit(repoDir, ["config", "remote.mirror.pushurl", mirrorDir]);
        yield* runGit(repoDir, ["push", "-u", "mirror", "feature/pr-other-host"]);
        failGhLookups(ghScenario);
        yield* expirePrLookupCache;

        expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      }),
  );

  it.effect("refreshMissingPullRequest finds a PR opened after a cached empty lookup", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/agent-opened-pr"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/agent-opened-pr"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: ["[]", lastKnownPrJson(320, "feature/agent-opened-pr")],
        },
      });
      const prListCalls = () => ghCalls.filter((call) => call.startsWith("pr list ")).length;

      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      yield* TestClock.adjust(Duration.millis(1_100));
      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      expect(prListCalls()).toBe(1);

      // A different checked-out branch leaves the cache alone.
      yield* manager.refreshMissingPullRequest({ cwd: repoDir, branch: "feature/other" });
      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();

      yield* manager.refreshMissingPullRequest({
        cwd: repoDir,
        branch: "feature/agent-opened-pr",
      });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(320);
      expect(prListCalls()).toBe(2);

      // A known PR stays cached.
      yield* manager.refreshMissingPullRequest({ cwd: repoDir });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(320);
      expect(prListCalls()).toBe(2);
    }),
  );

  it.effect("refreshMissingPullRequest drops an in-flight lookup that settles empty", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/racing-pr"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/racing-pr"]);

      const gate = yield* Deferred.make<void>();
      const statusDetailsCalls = { count: 0 };
      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: ["[]", lastKnownPrJson(321, "feature/racing-pr")],
          prListGate: Deferred.await(gate),
        },
        statusDetailsCalls,
      });
      const prListCalls = () => ghCalls.filter((call) => call.startsWith("pr list ")).length;

      const inFlight = yield* manager.status({ cwd: repoDir }).pipe(Effect.forkChild);
      while (prListCalls() === 0) {
        yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 5)));
      }
      const statusCallsBefore = statusDetailsCalls.count;
      yield* manager.refreshMissingPullRequest({ cwd: repoDir, branch: "feature/racing-pr" });
      // The refresh reads only the cache: no git status (and its upstream fetch) on the turn path.
      expect(statusDetailsCalls.count).toBe(statusCallsBefore);

      yield* Deferred.succeed(gate, undefined);
      expect((yield* Fiber.join(inFlight)).pr).toBeNull();
      yield* TestClock.adjust(Duration.millis(1_100));
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(321);
      expect(prListCalls()).toBe(2);
    }),
  );

  it.effect("refreshMissingPullRequest keeps the failure backoff", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/refresh-backoff"]);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/refresh-backoff"]);

      const ghScenario: FakeGhScenario = {};
      failGhLookups(ghScenario);
      const { manager, ghCalls } = yield* makeManager({ ghScenario });

      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      const callsAfterFailure = ghCalls.length;
      yield* manager.refreshMissingPullRequest({ cwd: repoDir });
      expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
      expect(ghCalls.length).toBe(callsAfterFailure);
    }),
  );

  it.effect("status does not show the PR of a local branch the current branch tracks", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/base"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/base"]);
      yield* runGit(repoDir, ["checkout", "--track", "-b", "feature/stacked", "feature/base"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListByHeadSelector: { "feature/base": lastKnownPrJson(400, "feature/base") },
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/stacked");
      expect(status.pr).toBeNull();
      expect(ghCalls.some((call) => call.includes("feature/base"))).toBe(false);
    }),
  );

  it.effect.each(["release/base", "origin/release/base", "refs/remotes/origin/release/base"])(
    "status does not show the PR of worktree base %s",
    (base) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
        yield* runGit(repoDir, ["checkout", "-b", "release/base"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "release/base"]);
        yield* runGit(repoDir, [
          "checkout",
          "--track",
          "-b",
          "feature/work",
          "origin/release/base",
        ]);
        yield* runGit(repoDir, ["config", "branch.feature/work.gh-merge-base", base]);
        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: { "release/base": lastKnownPrJson(450, "release/base") },
          },
        });
        expect((yield* manager.status({ cwd: repoDir })).pr).toBeNull();
        expect(ghCalls.some((call) => call.startsWith("pr list "))).toBe(false);
      }),
  );

  it.effect("status finds the PR of a stacked branch once it is pushed under its own name", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["remote", "add", "origin", yield* createBareRemote()]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/base-pushed"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/base-pushed"]);
      yield* runGit(repoDir, [
        "checkout",
        "--track",
        "-b",
        "feature/stacked-pushed",
        "feature/base-pushed",
      ]);
      yield* runGit(repoDir, ["push", "origin", "feature/stacked-pushed"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListByHeadSelector: {
            "feature/base-pushed": lastKnownPrJson(401, "feature/base-pushed"),
            "feature/stacked-pushed": lastKnownPrJson(402, "feature/stacked-pushed"),
          },
        },
      });

      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(402);
      expect(ghCalls.some((call) => call.includes(".:"))).toBe(false);
      expect(ghCalls.some((call) => call.includes("feature/base-pushed"))).toBe(false);
    }),
  );

  it.effect("status reads a remote's first URL when it has a second push URL", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/mirrored"]);
      const originDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", "https://github.com/acme/app.git"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "origin",
        "https://github.com/acme/app.git",
        originDir,
      );
      yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/mirrored"]);
      // `git remote set-url --add`: Git fetches from the first URL and also pushes to this one.
      yield* runGit(repoDir, [
        "config",
        "--add",
        "remote.origin.url",
        "git@github.com:mirror-owner/app.git",
      ]);

      const samePr = JSON.stringify([
        {
          number: 16,
          title: "Mirrored branch",
          url: "https://github.com/acme/app/pull/16",
          baseRefName: "main",
          headRefName: "feature/mirrored",
          state: "OPEN",
          isCrossRepository: false,
          headRepository: { nameWithOwner: "acme/app" },
          headRepositoryOwner: { login: "acme" },
        },
      ]);
      const { manager } = yield* makeManager({
        ghScenario: { prListByHeadSelector: { "feature/mirrored": samePr } },
      });

      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(16);
    }),
  );

  it.effect("status treats the only remote as the PR repository when there is no origin", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/only-remote"]);
      const upstreamDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "upstream", "https://github.com/acme/app.git"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "upstream",
        "https://github.com/acme/app.git",
        upstreamDir,
      );
      yield* runGit(repoDir, ["config", "remote.upstream.pushurl", upstreamDir]);
      yield* runGit(repoDir, ["push", "-u", "upstream", "feature/only-remote"]);

      const samePr = JSON.stringify([
        {
          number: 410,
          title: "Same-repo PR",
          url: "https://github.com/acme/app/pull/410",
          baseRefName: "main",
          headRefName: "feature/only-remote",
          state: "OPEN",
          isCrossRepository: false,
          headRepository: { nameWithOwner: "acme/app" },
          headRepositoryOwner: { login: "acme" },
        },
      ]);
      const { manager } = yield* makeManager({
        ghScenario: { prListByHeadSelector: { "feature/only-remote": samePr } },
      });
      expect((yield* manager.status({ cwd: repoDir })).pr?.number).toBe(410);

      // `gh repo set-default` pointing elsewhere makes the remote a fork again.
      yield* runGit(repoDir, ["config", "remote.upstream.gh-resolved", "other/app"]);
      const { manager: forkManager } = yield* makeManager({
        ghScenario: { prListByHeadSelector: { "feature/only-remote": samePr } },
      });
      expect((yield* forkManager.status({ cwd: repoDir })).pr).toBeNull();
    }),
  );

  it.effect("parses gh repository selectors", () =>
    Effect.sync(() => {
      expect(parseGhRepositorySelector("Acme/App")).toBe("acme/app");
      expect(parseGhRepositorySelector("github.example.com/acme/app")).toBe("acme/app");
      expect(parseGhRepositorySelector("base")).toBeNull();
      expect(parseGhRepositorySelector(undefined)).toBeNull();
      expect(parseGhRepositorySelectorHost("GHE.corp/acme/app")).toBe("ghe.corp");
      expect(parseGhRepositorySelectorHost("acme/app")).toBeNull();
      const dotCom = { nameWithOwner: "Acme/App", host: "github.com" };
      expect(ghSelectorMatchesRepository("acme/app", dotCom)).toBe(true);
      expect(ghSelectorMatchesRepository("github.com/acme/app", dotCom)).toBe(true);
      expect(ghSelectorMatchesRepository("ghe.corp/acme/app", dotCom)).toBe(false);
      expect(ghSelectorMatchesRepository("ghe.corp/acme/app", { ...dotCom, host: null })).toBe(
        true,
      );
      expect(ghSelectorMatchesRepository("other/app", dotCom)).toBe(false);
      expect(publishedRemoteName(".")).toBeNull();
      expect(publishedRemoteName("origin")).toBe("origin");
      expect(pullRequestHost("https://github.acme.corp/acme/app/pull/1")).toBe("github.acme.corp");
      expect(pullRequestHost("not a url")).toBeUndefined();
    }),
  );

  it.effect("status skips the PR lookup for a branch that was never pushed", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/never-pushed"]);

      const { manager, ghCalls } = yield* makeManager();

      const status = yield* manager.status({ cwd: repoDir });

      expect(status.branch).toBe("feature/never-pushed");
      expect(status.pr).toBeNull();
      expect(ghCalls.filter((call) => call.startsWith("pr list "))).toHaveLength(0);
    }),
  );

  it.effect("status still looks up PRs for a branch pushed without --set-upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pushed-no-upstream"]);
      yield* runGit(repoDir, ["push", "origin", "feature/pushed-no-upstream"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 214,
                title: "Pushed without upstream",
                url: "https://github.com/user/repo/pull/214",
                baseRefName: "main",
                headRefName: "feature/pushed-no-upstream",
                state: "OPEN",
                updatedAt: "2026-04-01T15:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.pr?.number).toBe(214);
    }),
  );

  it.effect("backs off repeated PR lookup failures past the healthy refresh cadence", () =>
    Effect.sync(() => {
      expect(Duration.toMillis(prLookupFailureTtl(1))).toBe(20_000);
      expect(Duration.toMillis(prLookupFailureTtl(2))).toBe(40_000);
      expect(Duration.toMillis(prLookupFailureTtl(4))).toBeGreaterThan(120_000);
      expect(Duration.toMillis(prLookupFailureTtl(20))).toBe(900_000);
    }),
  );

  it.effect("status hides merged PRs on the default branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 23,
                title: "Merged PR",
                url: "https://github.com/user/repo/pull/23",
                baseRefName: "feature/status-default-branch-target",
                headRefName: "main",
                state: "MERGED",
                mergedAt: "2026-01-30T10:00:00Z",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("main");
      expect(status.isDefaultBranch).toBe(true);
      expect(status.pr).toBeNull();
    }),
  );

  it.effect("status does not inherit a merged PR from a feature branch's default upstream", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/from-main", "origin/main"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 54,
                title: "Reverse merge from main",
                url: "https://github.com/user/repo/pull/54",
                baseRefName: "other-feature",
                headRefName: "main",
                state: "MERGED",
                mergedAt: "2023-09-28T03:21:10Z",
                updatedAt: "2023-09-28T03:21:10Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/from-main");
      expect(status.pr).toBeNull();
      expect(ghCalls.some((call) => call.includes("pr list"))).toBe(false);
    }),
  );

  it.effect("status does not inherit a PR from a feature branch tracking a non-main default", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "origin", "main:trunk"]);
      yield* runGit(repoDir, ["remote", "set-head", "origin", "trunk"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/from-trunk", "origin/trunk"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 55,
                title: "Reverse merge from trunk",
                url: "https://github.com/user/repo/pull/55",
                baseRefName: "other-feature",
                headRefName: "trunk",
                state: "MERGED",
                mergedAt: "2023-09-28T03:21:10Z",
                updatedAt: "2023-09-28T03:21:10Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/from-trunk");
      expect(status.pr).toBeNull();
      expect(ghCalls.some((call) => call.includes("pr list"))).toBe(false);
    }),
  );

  it.effect(
    "status preserves a fork PR whose head is named after the default branch",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "set-head", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["push", "fork-seed", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", "piedpiper/pr-777/main"]);
        yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/main"]);
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "fork-seed",
          "git@github.com:contributor/piedpiper-app.git",
          forkDir,
        );

        const { manager } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              main: JSON.stringify([
                {
                  number: 777,
                  title: "Fork PR from main",
                  url: "https://github.com/user/repo/pull/777",
                  baseRefName: "main",
                  headRefName: "main",
                  state: "OPEN",
                  updatedAt: "2026-03-10T07:00:00Z",
                  isCrossRepository: true,
                  headRepository: { nameWithOwner: "contributor/piedpiper-app" },
                  headRepositoryOwner: { login: "contributor" },
                },
              ]),
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.branch).toBe("piedpiper/pr-777/main");
        expect(status.pr?.number).toBe(777);
        expect(status.pr?.state).toBe("open");
      }),
    20_000,
  );

  it.effect(
    "status ignores unrelated fork PRs when the current branch tracks the same repository",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            prListSequence: [
              JSON.stringify([
                {
                  number: 1661,
                  title: "Fork PR from main",
                  url: "https://github.com/user/repo/pull/1661",
                  baseRefName: "main",
                  headRefName: "main",
                  state: "OPEN",
                  updatedAt: "2026-04-01T15:00:00Z",
                  isCrossRepository: true,
                  headRepository: {
                    nameWithOwner: "lnieuwenhuis/piedpiper",
                  },
                  headRepositoryOwner: {
                    login: "lnieuwenhuis",
                  },
                },
              ]),
            ],
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.branch).toBe("main");
        expect(status.pr).toBeNull();
      }),
  );

  it.effect("status detects cross-repo PRs from the upstream remote URL owner", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "statemachine"]);
      fs.writeFileSync(path.join(repoDir, "fork-pr.txt"), "fork pr\n");
      yield* runGit(repoDir, ["add", "fork-pr.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "statemachine"]);
      yield* runGit(repoDir, ["checkout", "-b", "piedpiper/pr-488/statemachine"]);
      yield* runGit(repoDir, ["branch", "--set-upstream-to", "fork-seed/statemachine"]);
      yield* configureVisibleRemoteUrlWithLocalRewrite(
        repoDir,
        "fork-seed",
        "git@github.com:jasonLaster/piedpiper-app.git",
        forkDir,
      );

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 488,
                title: "Rebase this PR on latest main",
                url: "https://github.com/user/repo/pull/488",
                baseRefName: "main",
                headRefName: "statemachine",
                state: "OPEN",
                updatedAt: "2026-03-10T07:00:00Z",
                isCrossRepository: true,
                headRepository: {
                  nameWithOwner: "jasonLaster/piedpiper-app",
                },
                headRepositoryOwner: {
                  login: "jasonLaster",
                },
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("piedpiper/pr-488/statemachine");
      expect(status.pr).toEqual({
        number: 488,
        title: "Rebase this PR on latest main",
        url: "https://github.com/user/repo/pull/488",
        baseBranch: "main",
        headBranch: "statemachine",
        state: "open",
      });
      expect(ghCalls).toEqual([
        "pr list --head statemachine --state all --limit 100 --json number,title,url,baseRefName,headRefName,state,mergedAt,updatedAt,isDraft,isCrossRepository,headRepository,headRepositoryOwner",
      ]);
    }),
  );

  it.effect(
    "status ignores synthetic local branch aliases when the upstream remote name contains slashes",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const upstreamDir = yield* createBareRemote();
        yield* configureRemote(repoDir, "origin", originDir, "origin");
        yield* configureRemote(repoDir, "my-org/upstream", upstreamDir, "my-org/upstream");

        yield* runGit(repoDir, ["checkout", "-b", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "origin", "effect-atom"]);
        yield* runGit(repoDir, ["push", "-u", "my-org/upstream", "effect-atom"]);
        yield* runGit(repoDir, ["config", "remote.origin.url", "git@github.com:user/repo.git"]);
        yield* runGit(repoDir, ["config", "remote.origin.pushurl", originDir]);
        // Both remotes show the same URL; it rewrites to the tracked remote's bare repo.
        yield* configureVisibleRemoteUrlWithLocalRewrite(
          repoDir,
          "my-org/upstream",
          "git@github.com:user/repo.git",
          upstreamDir,
        );
        yield* runGit(repoDir, ["config", "remote.my-org/upstream.pushurl", upstreamDir]);
        yield* runGit(repoDir, ["checkout", "main"]);
        yield* runGit(repoDir, ["branch", "-D", "effect-atom"]);
        yield* runGit(repoDir, ["checkout", "--track", "my-org/upstream/effect-atom"]);

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            prListByHeadSelector: {
              "effect-atom": JSON.stringify([
                {
                  number: 1618,
                  title: "Correct PR",
                  url: "https://github.com/user/repo/pull/1618",
                  baseRefName: "main",
                  headRefName: "effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-03-01T10:00:00Z",
                },
              ]),
              "upstream/effect-atom": JSON.stringify([
                {
                  number: 1518,
                  title: "Wrong PR",
                  url: "https://github.com/user/repo/pull/1518",
                  baseRefName: "main",
                  headRefName: "upstream/effect-atom",
                  state: "OPEN",
                  updatedAt: "2026-04-01T10:00:00Z",
                },
              ]),
            },
          },
        });

        const status = yield* manager.status({ cwd: repoDir });
        expect(status.branch).toBe("upstream/effect-atom");
        expect(status.pr).toEqual({
          number: 1618,
          title: "Correct PR",
          url: "https://github.com/user/repo/pull/1618",
          baseBranch: "main",
          headBranch: "effect-atom",
          state: "open",
        });
        expect(ghCalls.some((call) => call.includes("pr list --head upstream/effect-atom "))).toBe(
          false,
        );
        // gh matches the bare ref name, so owner-qualified selectors are never probed.
        expect(ghCalls.every((call) => !/--head \S*:/.test(call))).toBe(true);
      }),
  );

  it.effect("status returns merged PR state when latest PR was merged", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-merged-pr"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 22,
                title: "Merged PR",
                url: "https://github.com/user/repo/pull/22",
                baseRefName: "main",
                headRefName: "feature/status-merged-pr",
                state: "MERGED",
                mergedAt: "2026-01-30T10:00:00Z",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/status-merged-pr");
      expect(status.pr).toEqual({
        number: 22,
        title: "Merged PR",
        url: "https://github.com/user/repo/pull/22",
        baseBranch: "main",
        headBranch: "feature/status-merged-pr",
        state: "merged",
      });
    }),
  );

  it.effect("status prefers open PR when merged PR has newer updatedAt", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-open-over-merged"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          prListSequence: [
            JSON.stringify([
              {
                number: 45,
                title: "Merged PR",
                url: "https://github.com/user/repo/pull/45",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "MERGED",
                mergedAt: "2026-01-31T10:00:00Z",
                updatedAt: "2026-02-01T10:00:00Z",
              },
              {
                number: 46,
                title: "Open PR",
                url: "https://github.com/user/repo/pull/46",
                baseRefName: "main",
                headRefName: "feature/status-open-over-merged",
                state: "OPEN",
                updatedAt: "2026-01-30T10:00:00Z",
              },
            ]),
          ],
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/status-open-over-merged");
      expect(status.pr).toEqual({
        number: 46,
        title: "Open PR",
        url: "https://github.com/user/repo/pull/46",
        baseBranch: "main",
        headBranch: "feature/status-open-over-merged",
        state: "open",
      });
    }),
  );

  it.effect("status is resilient to gh lookup failures and returns pr null", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/status-no-gh"]);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/status-no-gh"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          failWith: new GitHubCliError({
            operation: "execute",
            detail: "GitHub CLI (`gh`) is required but not available on PATH.",
          }),
        },
      });

      const status = yield* manager.status({ cwd: repoDir });
      expect(status.branch).toBe("feature/status-no-gh");
      expect(status.pr).toBeNull();
    }),
  );

  it.effect("resolves pull requests from #number references", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 42,
            title: "Resolve PR",
            url: "https://github.com/user/repo/pull/42",
            baseRefName: "main",
            headRefName: "feature/resolve-pr",
            state: "open",
          },
        },
      });

      const result = yield* resolvePullRequest(manager, {
        cwd: repoDir,
        reference: "#42",
      });

      expect(result.pullRequest).toEqual({
        number: 42,
        title: "Resolve PR",
        url: "https://github.com/user/repo/pull/42",
        baseBranch: "main",
        headBranch: "feature/resolve-pr",
        state: "open",
      });
      expect(ghCalls.some((call) => call.startsWith("pr view 42 "))).toBe(true);
    }),
  );

  it.effect("prepares pull request threads in local mode by checking out the PR branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local"]);
      fs.writeFileSync(path.join(repoDir, "local.txt"), "local\n");
      yield* runGit(repoDir, ["add", "local.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Local PR branch"]);

      const { manager, ghCalls } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 64,
            title: "Local PR",
            url: "https://github.com/user/repo/pull/64",
            baseRefName: "main",
            headRefName: "feature/pr-local",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "#64",
        mode: "local",
      });

      expect(result.branch).toBe("feature/pr-local");
      expect(result.worktreePath).toBeNull();
      const branch = (yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim();
      expect(branch).toBe("feature/pr-local");
      expect(ghCalls).toContain("pr checkout 64");
      expect(ghCalls.some((call) => call.includes("--force"))).toBe(false);
    }),
  );

  it.effect.each([{ staged: false }, { staged: true }])(
    "refuses local pull request checkout when tracked changes are uncommitted (staged: $staged)",
    ({ staged }) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        fs.writeFileSync(path.join(repoDir, "README.md"), "work in progress\n");
        fs.writeFileSync(path.join(repoDir, "untracked.txt"), "untracked\n");
        if (staged) {
          yield* runGit(repoDir, ["add", "README.md"]);
        }
        const headBefore = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
        const statusBefore = (yield* runGit(repoDir, ["status", "--porcelain"])).stdout;

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 65,
              title: "Local PR",
              url: "https://github.com/user/repo/pull/65",
              baseRefName: "main",
              headRefName: "feature/pr-dirty",
              state: "open",
            },
          },
        });

        const errorMessage = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "#65",
          mode: "local",
        }).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );

        expect(errorMessage).toContain("uncommitted changes");
        expect(ghCalls.some((call) => call.startsWith("pr checkout"))).toBe(false);
        const branch = (yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim();
        expect(branch).toBe("main");
        expect(fs.readFileSync(path.join(repoDir, "README.md"), "utf8")).toBe("work in progress\n");
        expect((yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);
        expect((yield* runGit(repoDir, ["status", "--porcelain"])).stdout).toBe(statusBefore);
      }),
  );

  it.effect("allows local pull request checkout with only untracked files", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      fs.writeFileSync(path.join(repoDir, "untracked.txt"), "untracked\n");

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 66,
            title: "Local PR",
            url: "https://github.com/user/repo/pull/66",
            baseRefName: "main",
            headRefName: "feature/pr-untracked",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "#66",
        mode: "local",
      });

      expect(result.branch).toBe("feature/pr-untracked");
    }),
  );

  it.effect("prepares pull request threads in worktree mode on the PR head branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-worktree"]);
      fs.writeFileSync(path.join(repoDir, "worktree.txt"), "worktree\n");
      yield* runGit(repoDir, ["add", "worktree.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "PR worktree branch"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-worktree"]);
      yield* runGit(repoDir, ["push", "origin", "HEAD:refs/pull/77/head"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 77,
            title: "Worktree PR",
            url: "https://github.com/user/repo/pull/77",
            baseRefName: "main",
            headRefName: "feature/pr-worktree",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "77",
        mode: "worktree",
      });

      expect(result.branch).toBe("feature/pr-worktree");
      expect(result.worktreePath).not.toBeNull();
      expect(fs.existsSync(result.worktreePath as string)).toBe(true);
      const worktreeBranch = (yield* runGit(result.worktreePath as string, [
        "branch",
        "--show-current",
      ])).stdout.trim();
      expect(worktreeBranch).toBe("feature/pr-worktree");
    }),
  );

  it.effect("preserves fork upstream tracking when preparing a worktree PR thread", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-fork"]);
      fs.writeFileSync(path.join(repoDir, "fork.txt"), "fork\n");
      yield* runGit(repoDir, ["add", "fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 81,
            title: "Fork PR",
            url: "https://github.com/user/repo/pull/81",
            baseRefName: "main",
            headRefName: "feature/pr-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/piedpiper-app",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/piedpiper-app": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "81",
        mode: "worktree",
      });

      expect(result.worktreePath).not.toBeNull();
      const upstreamRef = (yield* runGit(result.worktreePath as string, [
        "rev-parse",
        "--abbrev-ref",
        "@{upstream}",
      ])).stdout.trim();
      expect(upstreamRef).toBe("fork-seed/feature/pr-fork");
      expect(upstreamRef.startsWith("origin/")).toBe(false);
      expect(
        (yield* runGit(result.worktreePath as string, [
          "config",
          "--get",
          "remote.fork-seed.url",
        ])).stdout.trim(),
      ).toBe(forkDir);
    }),
  );

  it.effect.each(["local", "worktree"] as const)(
    "looks up fork clone URLs on the PR's own GitHub host in %s mode",
    (mode) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-enterprise-fork"]);
        fs.writeFileSync(path.join(repoDir, "enterprise.txt"), "enterprise\n");
        yield* runGit(repoDir, ["add", "enterprise.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Enterprise fork PR branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-enterprise-fork"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        if (mode === "local") {
          yield* runGit(repoDir, ["branch", "-D", "feature/pr-enterprise-fork"]);
        }

        const { manager, ghCalls } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 83,
              title: "Enterprise fork PR",
              url: "https://github.acme.corp/user/repo/pull/83",
              baseRefName: "main",
              headRefName: "feature/pr-enterprise-fork",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "octocat/piedpiper-app",
              headRepositoryOwnerLogin: "octocat",
            },
            repositoryCloneUrls: {
              "octocat/piedpiper-app": { url: forkDir, sshUrl: forkDir },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "83",
          mode,
        });

        if (mode === "local") {
          expect(result.branch).toBe("feature/pr-enterprise-fork");
          expect(
            (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
          ).toBe("fork-seed/feature/pr-enterprise-fork");
        } else {
          expect(result.worktreePath).not.toBeNull();
        }
        const repoViews = ghCalls.filter((call) => call.startsWith("repo view "));
        expect(repoViews.length).toBeGreaterThan(0);
        expect(
          repoViews.every((call) =>
            call.startsWith("repo view github.acme.corp/octocat/piedpiper-app "),
          ),
        ).toBe(true);
      }),
  );

  it.effect("preserves fork upstream tracking when preparing a local PR thread", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-local-fork"]);
      fs.writeFileSync(path.join(repoDir, "local-fork.txt"), "local fork\n");
      yield* runGit(repoDir, ["add", "local-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Local fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-local-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "feature/pr-local-fork"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 82,
            title: "Local Fork PR",
            url: "https://github.com/user/repo/pull/82",
            baseRefName: "main",
            headRefName: "feature/pr-local-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/piedpiper-app",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/piedpiper-app": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "82",
        mode: "local",
      });

      expect(result.worktreePath).toBeNull();
      expect(result.branch).toBe("feature/pr-local-fork");
      expect(
        (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("fork-seed/feature/pr-local-fork");
    }),
  );

  it.effect("derives fork repository identity from PR URL when GitHub omits nameWithOwner", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "binbandit-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "fix/git-action-default-without-origin"]);
      fs.writeFileSync(path.join(repoDir, "derived-fork.txt"), "derived fork\n");
      yield* runGit(repoDir, ["add", "derived-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Derived fork PR branch"]);
      yield* runGit(repoDir, [
        "push",
        "-u",
        "binbandit-seed",
        "fix/git-action-default-without-origin",
      ]);
      yield* runGit(repoDir, ["checkout", "main"]);
      yield* runGit(repoDir, ["branch", "-D", "fix/git-action-default-without-origin"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 642,
            title: "fix: use commit as the default git action without origin",
            url: "https://github.com/user/piedpiper/pull/642",
            baseRefName: "main",
            headRefName: "fix/git-action-default-without-origin",
            state: "open",
            isCrossRepository: true,
            headRepositoryOwnerLogin: "binbandit",
          },
          repositoryCloneUrls: {
            "binbandit/piedpiper": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "642",
        mode: "local",
      });

      expect(result.branch).toBe("fix/git-action-default-without-origin");
      expect(result.worktreePath).toBeNull();
      expect(
        (yield* runGit(repoDir, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("binbandit-seed/fix/git-action-default-without-origin");
    }),
  );

  it.effect("reuses an existing dedicated worktree for the PR head branch", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-existing-worktree"]);
      fs.writeFileSync(path.join(repoDir, "existing.txt"), "existing\n");
      yield* runGit(repoDir, ["add", "existing.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Existing worktree branch"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-existing-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", worktreePath, "feature/pr-existing-worktree"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 78,
            title: "Existing worktree PR",
            url: "https://github.com/user/repo/pull/78",
            baseRefName: "main",
            headRefName: "feature/pr-existing-worktree",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "78",
        mode: "worktree",
      });

      expect(result.worktreePath && fs.realpathSync.native(result.worktreePath)).toBe(
        fs.realpathSync.native(worktreePath),
      );
      expect(result.branch).toBe("feature/pr-existing-worktree");
    }),
  );

  it.effect(
    "does not block fork PR worktree prep when the fork head branch collides with root main",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "fork-main-source"]);
        fs.writeFileSync(path.join(repoDir, "fork-main.txt"), "fork main\n");
        yield* runGit(repoDir, ["add", "fork-main.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork main branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "fork-main-source:main"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        const mainBefore = (yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim();

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 91,
              title: "Fork main PR",
              url: "https://github.com/user/repo/pull/91",
              baseRefName: "main",
              headRefName: "main",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "octocat/piedpiper-app",
              headRepositoryOwnerLogin: "octocat",
            },
            repositoryCloneUrls: {
              "octocat/piedpiper-app": {
                url: forkDir,
                sshUrl: forkDir,
              },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "91",
          mode: "worktree",
        });

        expect(result.branch).toBe("piedpiper/pr-91/main");
        expect(result.worktreePath).not.toBeNull();
        expect((yield* runGit(repoDir, ["branch", "--show-current"])).stdout.trim()).toBe("main");
        expect((yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim()).toBe(mainBefore);
        expect(
          (yield* runGit(result.worktreePath as string, [
            "branch",
            "--show-current",
          ])).stdout.trim(),
        ).toBe("piedpiper/pr-91/main");
      }),
  );

  it.effect(
    "does not overwrite an existing local main branch when preparing a fork PR worktree",
    () =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const originDir = yield* createBareRemote();
        const forkDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
        yield* runGit(repoDir, ["checkout", "-b", "fork-main-source"]);
        fs.writeFileSync(path.join(repoDir, "fork-main-second.txt"), "fork main second\n");
        yield* runGit(repoDir, ["add", "fork-main-second.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Fork main second branch"]);
        yield* runGit(repoDir, ["push", "-u", "fork-seed", "fork-main-source:main"]);
        yield* runGit(repoDir, ["checkout", "main"]);
        const localMainBefore = (yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim();
        yield* runGit(repoDir, ["checkout", "-b", "feature/root-branch"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 92,
              title: "Fork main overwrite PR",
              url: "https://github.com/user/repo/pull/92",
              baseRefName: "main",
              headRefName: "main",
              state: "open",
              isCrossRepository: true,
              headRepositoryNameWithOwner: "octocat/piedpiper-app",
              headRepositoryOwnerLogin: "octocat",
            },
            repositoryCloneUrls: {
              "octocat/piedpiper-app": {
                url: forkDir,
                sshUrl: forkDir,
              },
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "92",
          mode: "worktree",
        });

        expect(result.branch).toBe("piedpiper/pr-92/main");
        expect((yield* runGit(repoDir, ["rev-parse", "main"])).stdout.trim()).toBe(localMainBefore);
        expect(
          (yield* runGit(result.worktreePath as string, [
            "rev-parse",
            "--abbrev-ref",
            "@{upstream}",
          ])).stdout.trim(),
        ).toBe("fork-seed/main");
      }),
  );

  it.effect("reuses an existing PR worktree and restores fork upstream tracking", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/pr-reused-fork"]);
      fs.writeFileSync(path.join(repoDir, "reused-fork.txt"), "reused fork\n");
      yield* runGit(repoDir, ["add", "reused-fork.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Reused fork PR branch"]);
      yield* runGit(repoDir, ["push", "-u", "fork-seed", "feature/pr-reused-fork"]);
      yield* runGit(repoDir, ["checkout", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-reused-fork-${Date.now()}`);
      yield* runGit(repoDir, [
        "worktree",
        "add",
        "-b",
        "piedpiper/pr-83/feature/pr-reused-fork",
        worktreePath,
        "feature/pr-reused-fork",
      ]);
      yield* runGit(worktreePath, ["branch", "--unset-upstream"], true);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 83,
            title: "Reused Fork PR",
            url: "https://github.com/user/repo/pull/83",
            baseRefName: "main",
            headRefName: "feature/pr-reused-fork",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/piedpiper-app",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/piedpiper-app": {
              url: forkDir,
              sshUrl: forkDir,
            },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "83",
        mode: "worktree",
      });

      expect(result.worktreePath && fs.realpathSync.native(result.worktreePath)).toBe(
        fs.realpathSync.native(worktreePath),
      );
      expect(
        (yield* runGit(worktreePath, ["rev-parse", "--abbrev-ref", "@{upstream}"])).stdout.trim(),
      ).toBe("fork-seed/feature/pr-reused-fork");
    }),
  );

  it.effect("opens a fork PR in its own worktree when another worktree holds its head name", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const originDir = yield* createBareRemote();
      const forkDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", originDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
      yield* runGit(repoDir, ["push", "fork-seed", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", "feature/root-branch"]);
      const mainWorktreePath = path.join(repoDir, "..", `pr-own-main-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", mainWorktreePath, "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 94,
            title: "Fork main PR",
            url: "https://github.com/user/repo/pull/94",
            baseRefName: "main",
            headRefName: "main",
            state: "open",
            isCrossRepository: true,
            headRepositoryNameWithOwner: "octocat/piedpiper-app",
            headRepositoryOwnerLogin: "octocat",
          },
          repositoryCloneUrls: {
            "octocat/piedpiper-app": { url: forkDir, sshUrl: forkDir },
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "94",
        mode: "worktree",
      });

      // The user's own main is unrelated work: it keeps its checkout and upstream.
      expect(result.worktreePath).not.toBeNull();
      const prWorktreePath = result.worktreePath ?? "";
      expect(fs.realpathSync.native(prWorktreePath)).not.toBe(
        fs.realpathSync.native(mainWorktreePath),
      );
      expect(result.branch).toBe("piedpiper/pr-94/main");
      expect((yield* runGit(prWorktreePath, ["branch", "--show-current"])).stdout.trim()).toBe(
        result.branch,
      );
      expect(result.isOnPullRequestHead).toBe(true);
      expect(result.checkoutChanged).toBe(true);
      expect((yield* runGit(mainWorktreePath, ["branch", "--show-current"])).stdout.trim()).toBe(
        "main",
      );
      expect((yield* runGit(repoDir, ["config", "branch.main.remote"])).stdout.trim()).toBe(
        "origin",
      );
      expect(
        (yield* runGit(mainWorktreePath, [
          "rev-parse",
          "--abbrev-ref",
          "@{upstream}",
        ])).stdout.trim(),
      ).toBe("origin/main");
    }),
  );

  it.effect.each([
    { isCrossRepository: false, padding: 0 },
    { isCrossRepository: false, padding: 110 },
    { isCrossRepository: true, padding: 0 },
    { isCrossRepository: true, padding: 110 },
  ])(
    "reuses an existing PR worktree with $padding preceding branches (fork: $isCrossRepository)",
    ({ isCrossRepository, padding }) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        const forkDir = isCrossRepository ? yield* createBareRemote() : null;
        if (forkDir) {
          yield* runGit(repoDir, ["remote", "add", "fork-seed", forkDir]);
          yield* runGit(repoDir, ["push", "fork-seed", "main:pr-pagination"]);
        }
        const headBranch = "pr-pagination";
        const localBranch = isCrossRepository ? "piedpiper/pr-78/pr-pagination" : headBranch;
        yield* runGit(repoDir, ["branch", localBranch]);
        yield* runGit(repoDir, ["push", "origin", `${localBranch}:refs/pull/78/head`]);
        const worktreePath = path.join(repoDir, "..", `pr-page-${Date.now()}-${padding}`);
        yield* runGit(repoDir, ["worktree", "add", worktreePath, localBranch]);
        for (let index = 0; index < padding; index++) {
          yield* runGit(repoDir, [
            "branch",
            `a-padding-${String(index).padStart(3, "0")}/${localBranch}`,
          ]);
        }
        const gitCore = yield* GitCore;
        const firstPage = yield* gitCore.listBranches({ cwd: repoDir, query: localBranch });
        expect(firstPage.nextCursor !== null).toBe(padding > 0);
        expect(firstPage.branches.some((branch) => branch.name === localBranch)).toBe(
          padding === 0,
        );

        const { manager } = yield* makeManager({
          ghScenario: {
            repositoryCloneUrls: forkDir
              ? { "contributor/piedpiper-app": { url: forkDir, sshUrl: forkDir } }
              : {},
            pullRequest: {
              number: 78,
              title: "Paginated PR worktree",
              url: "https://github.com/user/piedpiper-app/pull/78",
              baseRefName: "main",
              headRefName: headBranch,
              state: "open",
              isCrossRepository,
              ...(isCrossRepository
                ? {
                    headRepositoryNameWithOwner: "contributor/piedpiper-app",
                    headRepositoryOwnerLogin: "contributor",
                  }
                : {}),
            },
          },
        });

        // Fetching directly into this checked-out branch would fail with git exit 128.
        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: "78",
          mode: "worktree",
        });
        expect(result.worktreePath && fs.realpathSync.native(result.worktreePath)).toBe(
          fs.realpathSync.native(worktreePath),
        );
        expect(result.branch).toBe(localBranch);
        expect(result.isOnPullRequestHead).toBe(true);
        expect((yield* runGit(worktreePath, ["branch", "--show-current"])).stdout.trim()).toBe(
          localBranch,
        );
      }),
  );

  // One PR commit pushed to origin, checked out in a worktree that tracks it, then a newer head.
  const makeReusedPullRequestWorktree = (input: {
    readonly number: number;
    readonly branch: string;
    readonly rewriteHead?: boolean;
  }) =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["checkout", "-b", input.branch]);
      fs.writeFileSync(path.join(repoDir, "pr.txt"), "first\n");
      yield* runGit(repoDir, ["add", "pr.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "First PR commit"]);
      yield* runGit(repoDir, ["push", "-u", "origin", input.branch]);
      const staleCommit = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
      yield* runGit(repoDir, ["checkout", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-reuse-${input.number}-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", worktreePath, input.branch]);

      const publisherDir = yield* makeTempDir("piedpiper-git-publisher-");
      yield* runGit(publisherDir, ["clone", remoteDir, "."]);
      yield* runGit(publisherDir, ["config", "user.email", "test@example.com"]);
      yield* runGit(publisherDir, ["config", "user.name", "Test User"]);
      yield* runGit(publisherDir, ["checkout", input.branch]);
      if (input.rewriteHead) {
        yield* runGit(publisherDir, ["reset", "--hard", "HEAD~1"]);
      }
      fs.writeFileSync(path.join(publisherDir, "pr.txt"), "second\n");
      yield* runGit(publisherDir, ["add", "pr.txt"]);
      yield* runGit(publisherDir, ["commit", "-m", "Second PR commit"]);
      yield* runGit(publisherDir, ["push", "--force", "origin", input.branch]);
      yield* runGit(publisherDir, [
        "push",
        "--force",
        "origin",
        `HEAD:refs/pull/${input.number}/head`,
      ]);
      const latestCommit = (yield* runGit(publisherDir, ["rev-parse", "HEAD"])).stdout.trim();

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: input.number,
            title: "Reused PR",
            url: `https://github.com/user/repo/pull/${input.number}`,
            baseRefName: "main",
            headRefName: input.branch,
            state: "open",
          },
        },
      });
      return { repoDir, worktreePath, staleCommit, latestCommit, manager };
    });

  it.effect.each([
    { localBranch: "ahead", expectedHead: "local", isOnPullRequestHead: false },
    { localBranch: "behind", expectedHead: "pull request", isOnPullRequestHead: true },
    { localBranch: "rewritten", expectedHead: "pull request", isOnPullRequestHead: true },
  ] as const)(
    "moves an existing PR branch into a new worktree only when nothing is lost ($localBranch)",
    ({ localBranch, expectedHead, isOnPullRequestHead }) =>
      Effect.gen(function* () {
        const number = 130;
        const branch = "feature/pr-existing";
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const remoteDir = yield* createBareRemote();
        yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
        yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
        yield* runGit(repoDir, ["checkout", "-b", branch]);
        fs.writeFileSync(path.join(repoDir, "existing.txt"), "pushed\n");
        yield* runGit(repoDir, ["add", "existing.txt"]);
        yield* runGit(repoDir, ["commit", "-m", "Pushed PR commit"]);
        yield* runGit(repoDir, ["push", "-u", "origin", branch]);
        if (localBranch === "ahead") {
          fs.writeFileSync(path.join(repoDir, "mine.txt"), "mine\n");
          yield* runGit(repoDir, ["add", "mine.txt"]);
          yield* runGit(repoDir, ["commit", "-m", "My unpublished commit"]);
          yield* runGit(repoDir, ["push", "origin", `origin/${branch}:refs/pull/${number}/head`]);
        } else if (localBranch === "behind") {
          yield* runGit(repoDir, ["checkout", "-b", "author-push"]);
          fs.writeFileSync(path.join(repoDir, "authored.txt"), "authored\n");
          yield* runGit(repoDir, ["add", "authored.txt"]);
          yield* runGit(repoDir, ["commit", "-m", "New PR head commit"]);
          yield* runGit(repoDir, ["push", "origin", `author-push:${branch}`]);
          yield* runGit(repoDir, ["push", "origin", `author-push:refs/pull/${number}/head`]);
        } else {
          yield* runGit(repoDir, ["checkout", "-b", "author-rewrite"]);
          fs.writeFileSync(path.join(repoDir, "existing.txt"), "rewritten\n");
          yield* runGit(repoDir, ["add", "existing.txt"]);
          yield* runGit(repoDir, ["commit", "--amend", "-m", "Rewritten PR head"]);
          yield* runGit(repoDir, ["push", "--force", "origin", `author-rewrite:${branch}`]);
          yield* runGit(repoDir, ["push", "origin", `author-rewrite:refs/pull/${number}/head`]);
        }
        const localHead = (yield* runGit(repoDir, ["rev-parse", branch])).stdout.trim();
        const pullHead = (yield* runGit(repoDir, [
          "ls-remote",
          "origin",
          `refs/heads/${branch}`,
        ])).stdout.split("\t")[0];
        yield* runGit(repoDir, ["checkout", "main"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number,
              title: "Existing branch PR",
              url: `https://github.com/user/repo/pull/${number}`,
              baseRefName: "main",
              headRefName: branch,
              state: "open",
            },
          },
        });

        const result = yield* preparePullRequestThread(manager, {
          cwd: repoDir,
          reference: String(number),
          mode: "worktree",
        });

        const head = expectedHead === "local" ? localHead : pullHead;
        expect((yield* runGit(repoDir, ["rev-parse", branch])).stdout.trim()).toBe(head);
        expect(
          (yield* runGit(result.worktreePath as string, ["rev-parse", "HEAD"])).stdout.trim(),
        ).toBe(head);
        expect(result).toMatchObject({ branch, isOnPullRequestHead, checkoutChanged: true });
      }),
  );

  it.effect("fast-forwards a reused PR worktree to the latest pull request commit", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, latestCommit, manager } = yield* makeReusedPullRequestWorktree(
        {
          number: 120,
          branch: "feature/pr-ff",
        },
      );

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "120",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(true);
      expect(result.checkoutChanged).toBe(true);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(latestCommit);

      const again = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "120",
        mode: "worktree",
      });
      expect(again.isOnPullRequestHead).toBe(true);
      expect(again.checkoutChanged).toBe(false);
    }),
  );

  it.effect("follows a force-pushed head when the reused worktree holds nothing of its own", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, staleCommit, latestCommit, manager } =
        yield* makeReusedPullRequestWorktree({
          number: 121,
          branch: "feature/pr-forced",
          rewriteHead: true,
        });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "121",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(true);
      expect(result.checkoutChanged).toBe(true);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(latestCommit);
      expect((yield* runGit(repoDir, ["rev-parse", preRefreshRef(121)])).stdout.trim()).toBe(
        staleCommit,
      );
      // The move went through the pull ref, which must not leave the branch reading as ahead.
      expect((yield* runGit(worktreePath, ["rev-parse", "@{upstream}"])).stdout.trim()).toBe(
        latestCommit,
      );
    }),
  );

  it.effect("follows a force-pushed head after a background fetch moved the tracking ref", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, staleCommit, latestCommit, manager } =
        yield* makeReusedPullRequestWorktree({
          number: 128,
          branch: "feature/pr-forced-fetched",
          rewriteHead: true,
        });
      yield* runGit(repoDir, ["fetch", "origin"]);
      expect((yield* runGit(worktreePath, ["rev-parse", "@{upstream}"])).stdout.trim()).toBe(
        latestCommit,
      );

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "128",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(true);
      expect(result.checkoutChanged).toBe(true);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(latestCommit);
      expect((yield* runGit(repoDir, ["rev-parse", preRefreshRef(128)])).stdout.trim()).toBe(
        staleCommit,
      );
    }),
  );

  it.effect("keeps own commits after a background fetch moved the tracking ref", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, manager } = yield* makeReusedPullRequestWorktree({
        number: 129,
        branch: "feature/pr-own-commit-fetched",
        rewriteHead: true,
      });
      fs.writeFileSync(path.join(worktreePath, "own.txt"), "own\n");
      yield* runGit(worktreePath, ["add", "own.txt"]);
      yield* runGit(worktreePath, ["commit", "-m", "My own commit"]);
      const ownCommit = (yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
      yield* runGit(repoDir, ["fetch", "origin"]);

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "129",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(false);
      expect(result.checkoutChanged).toBe(false);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(ownCommit);
    }),
  );

  it.effect("reports a local checkout it cannot compare with the head as not on it", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 130,
            title: "Local PR",
            url: "https://github.com/user/repo/pull/130",
            baseRefName: "main",
            headRefName: "feature/pr-local-unknown",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "130",
        mode: "local",
      });

      expect(result.isOnPullRequestHead).toBe(false);
    }),
  );

  it.effect("keeps uncommitted changes in a reused PR worktree and reports it as off head", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, staleCommit, manager } = yield* makeReusedPullRequestWorktree({
        number: 122,
        branch: "feature/pr-dirty-reuse",
      });
      fs.writeFileSync(path.join(worktreePath, "scratch.txt"), "local\n");

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "122",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(false);
      expect(result.checkoutChanged).toBe(false);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(staleCommit);
      expect(fs.readFileSync(path.join(worktreePath, "scratch.txt"), "utf8")).toBe("local\n");
    }),
  );

  it.effect("keeps a reused PR worktree's own commits when the head was force-pushed", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, manager } = yield* makeReusedPullRequestWorktree({
        number: 123,
        branch: "feature/pr-own-commit",
        rewriteHead: true,
      });
      fs.writeFileSync(path.join(worktreePath, "own.txt"), "own\n");
      yield* runGit(worktreePath, ["add", "own.txt"]);
      yield* runGit(worktreePath, ["commit", "-m", "My own commit"]);
      const ownCommit = (yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "123",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(false);
      expect(result.checkoutChanged).toBe(false);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(ownCommit);
    }),
  );

  it.effect("never moves a reused PR worktree onto an upstream that is not the PR head", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      const worktreePath = path.join(repoDir, "..", `pr-reuse-main-${Date.now()}`);
      yield* runGit(repoDir, ["worktree", "add", "-b", "feature/pr-gone", worktreePath, "main"]);
      yield* runGit(worktreePath, ["branch", "--set-upstream-to", "origin/main"]);
      const before = (yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim();
      fs.writeFileSync(path.join(repoDir, "main-only.txt"), "main\n");
      yield* runGit(repoDir, ["add", "main-only.txt"]);
      yield* runGit(repoDir, ["commit", "-m", "Advance main"]);
      yield* runGit(repoDir, ["push", "origin", "main"]);

      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 124,
            title: "Head branch deleted",
            url: "https://github.com/user/repo/pull/124",
            baseRefName: "main",
            headRefName: "feature/pr-gone",
            state: "open",
          },
        },
      });

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "124",
        mode: "worktree",
      });

      expect(result.isOnPullRequestHead).toBe(false);
      expect(result.checkoutChanged).toBe(false);
      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(before);
    }),
  );

  it.effect("ignores a pull ref that disagrees with GitHub's reported head", () =>
    Effect.gen(function* () {
      const { repoDir, worktreePath, staleCommit, latestCommit } =
        yield* makeReusedPullRequestWorktree({
          number: 125,
          branch: "feature/pr-wrong-ref",
        });
      const { manager } = yield* makeManager({
        ghScenario: {
          pullRequest: {
            number: 125,
            title: "Reused PR",
            url: "https://github.com/user/repo/pull/125",
            baseRefName: "main",
            headRefName: "feature/pr-wrong-ref",
            headRefOid: staleCommit,
            state: "open",
          },
        },
      });
      expect(latestCommit).not.toBe(staleCommit);

      const result = yield* preparePullRequestThread(manager, {
        cwd: repoDir,
        reference: "125",
        mode: "worktree",
      });

      expect((yield* runGit(worktreePath, ["rev-parse", "HEAD"])).stdout.trim()).toBe(staleCommit);
      expect(result.isOnPullRequestHead).toBe(true);
      expect(result.checkoutChanged).toBe(false);
    }),
  );

  it.effect("reports a local PR checkout that is not on GitHub's head without resetting it", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const head = (yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

      const pullRequest = {
        title: "Local PR",
        baseRefName: "main",
        state: "open" as const,
      };
      const onHead = yield* makeManager({
        ghScenario: {
          pullRequest: {
            ...pullRequest,
            number: 126,
            url: "https://github.com/user/repo/pull/126",
            headRefName: "feature/pr-local-on-head",
            headRefOid: head,
          },
        },
      });
      const onHeadResult = yield* preparePullRequestThread(onHead.manager, {
        cwd: repoDir,
        reference: "126",
        mode: "local",
      });
      expect(onHeadResult.isOnPullRequestHead).toBe(true);

      const offHead = yield* makeManager({
        ghScenario: {
          pullRequest: {
            ...pullRequest,
            number: 127,
            url: "https://github.com/user/repo/pull/127",
            headRefName: "feature/pr-local-off-head",
            headRefOid: "0".repeat(40),
          },
        },
      });
      const offHeadResult = yield* preparePullRequestThread(offHead.manager, {
        cwd: repoDir,
        reference: "127",
        mode: "local",
      });
      expect(offHeadResult.isOnPullRequestHead).toBe(false);
      expect((yield* runGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim()).toBe(head);
    }),
  );

  it.effect("keeps another branch's upstream when a reused PR worktree switches branches", () =>
    Effect.gen(function* () {
      const repoDir = yield* makeTempDir("piedpiper-git-manager-");
      yield* initRepo(repoDir);
      const remoteDir = yield* createBareRemote();
      yield* runGit(repoDir, ["remote", "add", "origin", remoteDir]);
      yield* runGit(repoDir, ["push", "-u", "origin", "main"]);
      yield* runGit(repoDir, ["branch", "feature/pr-switched"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "feature/pr-switched"]);
      yield* runGit(repoDir, ["push", "origin", "feature/pr-switched:refs/pull/91/head"]);
      yield* runGit(repoDir, ["branch", "separate-work"]);
      yield* runGit(repoDir, ["push", "-u", "origin", "separate-work"]);
      const worktreePath = path.join(repoDir, "..", `pr-switched-${path.basename(repoDir)}`);
      yield* runGit(repoDir, ["worktree", "add", worktreePath, "feature/pr-switched"]);
      let switched = false;
      const { manager } = yield* makeManager({
        // The reused worktree's upstream read, after the manager found which branch it holds.
        beforeGitExecute: (args) => {
          if (switched || !args.join(" ").endsWith("@{upstream}^{commit}")) return;
          switched = true;
          runGitSyncForFakeGh(worktreePath, ["switch", "separate-work"]);
        },
        ghScenario: {
          pullRequest: {
            number: 91,
            title: "Switched PR worktree",
            url: "https://github.com/user/repo/pull/91",
            baseRefName: "main",
            headRefName: "feature/pr-switched",
            state: "open",
            headRepositoryNameWithOwner: "user/repo",
            headRepositoryOwnerLogin: "user",
          },
          repositoryCloneUrls: {
            "user/repo": { url: remoteDir, sshUrl: remoteDir },
          },
        },
      });

      yield* Effect.exit(
        preparePullRequestThread(manager, { cwd: repoDir, reference: "91", mode: "worktree" }),
      );

      expect(switched).toBe(true);
      const upstreamOf = (branch: string) =>
        runGit(repoDir, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]).pipe(
          Effect.map((output) => output.stdout.trim()),
        );
      expect(yield* upstreamOf("separate-work")).toBe("origin/separate-work");
      expect(yield* upstreamOf("feature/pr-switched")).toBe("origin/feature/pr-switched");
    }),
  );

  it.effect.each([{ projectDir: "." }, { projectDir: "package" }])(
    "rejects worktree prep from $projectDir when the PR head branch is checked out in the main repo",
    ({ projectDir }) =>
      Effect.gen(function* () {
        const repoDir = yield* makeTempDir("piedpiper-git-manager-");
        yield* initRepo(repoDir);
        const cwd = path.join(repoDir, projectDir);
        fs.mkdirSync(cwd, { recursive: true });
        yield* runGit(repoDir, ["checkout", "-b", "feature/pr-root-only"]);

        const { manager } = yield* makeManager({
          ghScenario: {
            pullRequest: {
              number: 79,
              title: "Root-only PR",
              url: "https://github.com/user/repo/pull/79",
              baseRefName: "main",
              headRefName: "feature/pr-root-only",
              state: "open",
            },
          },
        });

        const errorMessage = yield* preparePullRequestThread(manager, {
          cwd,
          reference: "79",
          mode: "worktree",
        }).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );

        expect(errorMessage).toContain("already checked out in the main repo");
      }),
  );

  // ---------------------------------------------------------------------------
  // Default-branch / feature-branch guard rails
  // ---------------------------------------------------------------------------
});
