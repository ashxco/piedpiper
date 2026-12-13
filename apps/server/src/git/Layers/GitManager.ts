import { Cache, Duration, Effect, Exit, Layer, Option, Semaphore } from "effect";

import { GitManager, type GitManagerShape } from "../Services/GitManager.ts";
import { GitCore, GitStatusDetails } from "../Services/GitCore.ts";
import { GitHubCli } from "../Services/GitHubCli.ts";
import { extractBranchNameFromRemoteRef } from "../remoteRefs.ts";
import {
  fetchPullRequestHeadCommit,
  fetchRefCommit,
  refreshCheckedOutBranch,
  resolveCommit,
  resolvePublishedHeadCommit,
} from "./GitManagerPullRequestRefresh.ts";
import { DefaultBranchAutoPull } from "../../defaultBranchAutoPull.ts";
import {
  type BranchHeadContext,
  type PullRequestHeadRemoteInfo,
  type PullRequestInfo,
  type ResolvedPullRequest,
  appendUnique,
  canonicalizeExistingPath,
  gitManagerError,
  isNotGitRepositoryError,
  matchesBranchHeadContext,
  normalizePullRequestReference,
  parseGitHubRemoteUrl,
  type GitHubRemote,
  parsePullRequestList,
  parseRepositoryOwnerLogin,
  resolveHeadRepositoryNameWithOwner,
  resolvePullRequestWorktreeLocalBranchName,
  shouldPreferSshRemote,
  toPullRequestHeadRemoteInfo,
  toResolvedPullRequest,
  toStatusPr,
} from "./PullRequestNormalizer.ts";

const STATUS_RESULT_CACHE_TTL = Duration.seconds(1);
const STATUS_RESULT_CACHE_CAPACITY = 2_048;
// Passive reads cache apart from normal ones: their ahead/behind counts may rest on an older fetch.
const PASSIVE_STATUS_CACHE_KEY_SUFFIX = "\u0000passive";
const PR_LOOKUP_CACHE_TTL = Duration.minutes(2);
const PR_LOOKUP_FAILURE_BASE_TTL = Duration.seconds(20);
const PR_LOOKUP_FAILURE_MAX_TTL = Duration.minutes(15);
const PR_LOOKUP_CACHE_CAPACITY = 2_048;
const GITHUB_HEAD_BRANCH_PROBE_LIMIT = 100;

const isDefaultBranchName = (branch: string, defaultBranch: string | null) =>
  defaultBranch !== null ? branch === defaultBranch : branch === "main" || branch === "master";

/**
 * How long a failed PR lookup stays cached, given the consecutive failures for
 * that key. A throttled `gh` call fails fast, so a flat short TTL would re-ask
 * faster than a healthy branch does; back off exponentially instead.
 */
export function prLookupFailureTtl(consecutiveFailures: number): Duration.Duration {
  const exponent = Math.max(0, consecutiveFailures - 1);
  const backoffMs = Duration.toMillis(PR_LOOKUP_FAILURE_BASE_TTL) * Math.pow(2, exponent);
  return Duration.min(Duration.millis(backoffMs), PR_LOOKUP_FAILURE_MAX_TTL);
}

// A branch remote of "." tracks another local branch, which no PR can have as its head.
export function publishedRemoteName(branchRemote: string | null): string | null {
  return branchRemote === "." ? null : branchRemote;
}

/** The trailing `owner/repo` of a gh repository selector (`[HOST/]OWNER/REPO`), lowercased. */
export function parseGhRepositorySelector(selector: string | null | undefined): string | null {
  const parts = (selector ?? "")
    .trim()
    .split("/")
    .filter((part) => part.length > 0);
  if (parts.length < 2 || parts.length > 3) {
    return null;
  }
  return parts.slice(-2).join("/").toLowerCase();
}

/** The lowercased host of a host-qualified gh repository selector (`HOST/OWNER/REPO`), else null. */
export function parseGhRepositorySelectorHost(selector: string | null | undefined): string | null {
  const parts = (selector ?? "")
    .trim()
    .split("/")
    .filter((part) => part.length > 0);
  return parts.length === 3 && parts[0] !== undefined ? parts[0].toLowerCase() : null;
}

/** Whether a gh repository selector names this repository; hosts are compared only when both are known. */
export function ghSelectorMatchesRepository(
  selector: string | null | undefined,
  repository: { readonly nameWithOwner: string | null; readonly host: string | null },
): boolean {
  const selectorHost = parseGhRepositorySelectorHost(selector);
  if (
    selectorHost !== null &&
    repository.host !== null &&
    selectorHost !== repository.host.toLowerCase()
  ) {
    return false;
  }
  return parseGhRepositorySelector(selector) === (repository.nameWithOwner?.toLowerCase() ?? null);
}

function remoteUrlKey(remoteUrl: string | null, gitHubRemote: GitHubRemote | null): string | null {
  if (gitHubRemote) {
    return `github:${gitHubRemote.host}/${gitHubRemote.nameWithOwner.toLowerCase()}`;
  }
  const trimmed = remoteUrl?.trim() ?? "";
  return trimmed.length > 0
    ? trimmed
        .toLowerCase()
        .replace(/\/+$/, "")
        .replace(/\.git$/, "")
    : null;
}

/** The GitHub host a PR URL lives on (e.g. an Enterprise server), for host-qualified gh lookups. */
export function pullRequestHost(url: string): string | undefined {
  return URL.parse(url)?.host || undefined;
}

function rememberBounded<V>(map: Map<string, V>, key: string, value: V): void {
  if (!map.has(key) && map.size >= PR_LOOKUP_CACHE_CAPACITY) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}
// `gh pr list --head` matches the bare ref name, so `owner:branch` selectors only waste a call;
// a full page lets matchesBranchHeadContext pick the right fork (first:100 costs the same as first:1).
const probeableHeadSelectors = (headSelectors: ReadonlyArray<string>) =>
  headSelectors.filter((selector) => !selector.includes(":"));

function isMissingPrLookup(result: { readonly latest: unknown }): boolean {
  return result.latest === null;
}
export const makeGitManager = Effect.fn("makeGitManager")(function* () {
  const gitCore = yield* GitCore;
  const gitHubCli = yield* GitHubCli;
  const defaultBranchAutoPull = yield* DefaultBranchAutoPull;

  // Git fetches from a remote's first URL; `config --get` returns the last of several, such as a
  // second push URL added with `git remote set-url --add`.
  const readRemoteUrl = (cwd: string, remoteName: string) =>
    gitCore
      .execute({
        operation: "GitManager.readRemoteUrl",
        cwd,
        args: ["config", "--get-all", `remote.${remoteName}.url`],
        allowNonZeroExit: true,
      })
      .pipe(Effect.map((result) => result.stdout.split("\n", 1)[0]?.trim() || null));

  const configurePullRequestHeadUpstreamBase = Effect.fn("configurePullRequestHeadUpstream")(
    function* (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) {
      const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";
      if (repositoryNameWithOwner.length === 0) {
        return;
      }

      const cloneUrls = yield* gitHubCli.getRepositoryCloneUrls({
        cwd,
        repository: repositoryNameWithOwner,
        host: pullRequestHost(pullRequest.url),
      });
      const originRemoteUrl = yield* readRemoteUrl(cwd, "origin");
      const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
      const preferredRemoteName =
        pullRequest.headRepositoryOwnerLogin?.trim() ||
        repositoryNameWithOwner.split("/")[0]?.trim() ||
        "fork";
      const remoteName = yield* gitCore.ensureRemote({
        cwd,
        preferredName: preferredRemoteName,
        url: remoteUrl,
      });

      yield* gitCore.setBranchUpstream({
        cwd,
        branch: localBranch,
        remoteName,
        remoteBranch: pullRequest.headBranch,
      });
    },
  );

  const configurePullRequestHeadUpstream = (
    cwd: string,
    pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
    localBranch = pullRequest.headBranch,
  ) =>
    configurePullRequestHeadUpstreamBase(cwd, pullRequest, localBranch).pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          `GitManager.configurePullRequestHeadUpstream: failed to configure upstream for ${localBranch} -> ${pullRequest.headBranch} in ${cwd}: ${error.message}`,
        ).pipe(Effect.asVoid),
      ),
    );

  const materializePullRequestHeadBranchBase = Effect.fn("materializePullRequestHeadBranch")(
    function* (
      cwd: string,
      pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
      localBranch = pullRequest.headBranch,
    ) {
      const repositoryNameWithOwner = resolveHeadRepositoryNameWithOwner(pullRequest) ?? "";

      if (repositoryNameWithOwner.length === 0) {
        yield* gitCore.fetchPullRequestBranch({
          cwd,
          prNumber: pullRequest.number,
          branch: localBranch,
        });
        return;
      }

      const cloneUrls = yield* gitHubCli.getRepositoryCloneUrls({
        cwd,
        repository: repositoryNameWithOwner,
        host: pullRequestHost(pullRequest.url),
      });
      const originRemoteUrl = yield* readRemoteUrl(cwd, "origin");
      const remoteUrl = shouldPreferSshRemote(originRemoteUrl) ? cloneUrls.sshUrl : cloneUrls.url;
      const preferredRemoteName =
        pullRequest.headRepositoryOwnerLogin?.trim() ||
        repositoryNameWithOwner.split("/")[0]?.trim() ||
        "fork";
      const remoteName = yield* gitCore.ensureRemote({
        cwd,
        preferredName: preferredRemoteName,
        url: remoteUrl,
      });

      yield* gitCore.fetchRemoteBranch({
        cwd,
        remoteName,
        remoteBranch: pullRequest.headBranch,
        localBranch,
      });
      yield* gitCore.setBranchUpstream({
        cwd,
        branch: localBranch,
        remoteName,
        remoteBranch: pullRequest.headBranch,
      });
    },
  );

  const materializePullRequestHeadBranch = (
    cwd: string,
    pullRequest: ResolvedPullRequest & PullRequestHeadRemoteInfo,
    localBranch = pullRequest.headBranch,
  ) =>
    materializePullRequestHeadBranchBase(cwd, pullRequest, localBranch).pipe(
      Effect.catch(() =>
        gitCore.fetchPullRequestBranch({
          cwd,
          prNumber: pullRequest.number,
          branch: localBranch,
        }),
      ),
    );
  const normalizeStatusCacheKey = (cwd: string) =>
    Effect.tryPromise(() => canonicalizeExistingPath(cwd)).pipe(
      Effect.catch(() => Effect.succeed(cwd)),
    );
  const readStatus = Effect.fn("readStatus")(function* (cacheKey: string) {
    const passive = cacheKey.endsWith(PASSIVE_STATUS_CACHE_KEY_SUFFIX);
    const cwd = passive ? cacheKey.slice(0, -PASSIVE_STATUS_CACHE_KEY_SUFFIX.length) : cacheKey;
    // Auto-pull fast-forwards to the fetched upstream ref, so it still needs the fetch on its roots.
    const skipUpstreamRefresh = passive && !(yield* defaultBranchAutoPull.keepsRefsFresh(cwd));
    const statusOptions = { failWhenIndexLocked: true, skipUpstreamRefresh };
    const initialDetails = yield* gitCore.statusDetails(cwd, statusOptions).pipe(
      Effect.catchIf(isNotGitRepositoryError, () =>
        Effect.succeed({
          isRepo: false,
          hasOriginRemote: false,
          isDefaultBranch: false,
          branch: null,
          upstreamRef: null,
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          defaultBranch: null,
        } satisfies GitStatusDetails),
      ),
      Effect.tapError(() =>
        passive && !skipUpstreamRefresh
          ? defaultBranchAutoPull.recordStatusFailure(cwd)
          : Effect.void,
      ),
    );
    const pulled = initialDetails.isRepo
      ? yield* defaultBranchAutoPull.maybePull(cwd, initialDetails)
      : false;
    const details = pulled
      ? yield* gitCore
          .statusDetails(cwd, statusOptions)
          .pipe(Effect.orElseSucceed(() => initialDetails))
      : initialDetails;

    const pr =
      details.isRepo && details.branch !== null
        ? yield* lookupStatusPr(cwd, {
            branch: details.branch,
            upstreamRef: details.upstreamRef,
            defaultBranch: details.defaultBranch ?? null,
            isDefaultBranch: details.isDefaultBranch,
          })
        : null;

    return {
      isRepo: details.isRepo,
      hasOriginRemote: details.hasOriginRemote,
      isDefaultBranch: details.isDefaultBranch,
      branch: details.branch,
      hasWorkingTreeChanges: details.hasWorkingTreeChanges,
      workingTree: details.workingTree,
      hasUpstream: details.hasUpstream,
      aheadCount: details.aheadCount,
      behindCount: details.behindCount,
      pr,
    };
  });
  const statusResultCache = yield* Cache.makeWith({
    capacity: STATUS_RESULT_CACHE_CAPACITY,
    lookup: readStatus,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? STATUS_RESULT_CACHE_TTL : Duration.zero),
  });
  const invalidateStatusEntries = (cwd: string) =>
    Effect.all(
      [
        Cache.invalidate(statusResultCache, cwd),
        Cache.invalidate(statusResultCache, `${cwd}${PASSIVE_STATUS_CACHE_KEY_SUFFIX}`),
      ],
      { discard: true },
    );
  // Git actions are the explicit-freshness path: they also bypass the slower PR lookup cache.
  const invalidateStatusResultCache = (cwd: string) =>
    normalizeStatusCacheKey(cwd).pipe(
      Effect.tap((key) => Effect.sync(() => bumpPrLookupEpoch(key))),
      Effect.flatMap(invalidateStatusEntries),
    );

  const readConfigValueNullable = (cwd: string, key: string) =>
    gitCore.readConfigValue(cwd, key).pipe(Effect.catch(() => Effect.succeed(null)));

  const resolveRemoteRepositoryContext = Effect.fn("resolveRemoteRepositoryContext")(function* (
    cwd: string,
    remoteName: string | null,
  ) {
    if (!remoteName) {
      return {
        remoteUrlKey: null,
        repositoryHost: null,
        repositoryNameWithOwner: null,
        ownerLogin: null,
      };
    }

    const remoteUrl = yield* readRemoteUrl(cwd, remoteName).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    const gitHubRemote = parseGitHubRemoteUrl(remoteUrl);
    const repositoryNameWithOwner = gitHubRemote?.nameWithOwner ?? null;
    return {
      remoteUrlKey: remoteUrlKey(remoteUrl, gitHubRemote),
      repositoryHost: gitHubRemote?.host ?? null,
      repositoryNameWithOwner,
      ownerLogin: parseRepositoryOwnerLogin(repositoryNameWithOwner),
    };
  });

  // The branch usually tracks origin, so read origin once instead of twice.
  const resolveHeadAndOriginContexts = (cwd: string, remoteName: string | null) =>
    remoteName === "origin"
      ? resolveRemoteRepositoryContext(cwd, "origin").pipe(
          Effect.map((origin) => [origin, origin] as const),
        )
      : Effect.all(
          [
            resolveRemoteRepositoryContext(cwd, remoteName),
            resolveRemoteRepositoryContext(cwd, "origin"),
          ],
          { concurrency: "unbounded" },
        );

  const countRemotes = (cwd: string) =>
    gitCore
      .execute({
        operation: "GitManager.resolveBranchHeadContext.remotes",
        cwd,
        args: ["remote"],
        timeoutMs: 5_000,
      })
      .pipe(
        Effect.map(
          (result) => result.stdout.split("\n").filter((name) => name.trim().length > 0).length,
        ),
        Effect.catch(() => Effect.succeed(0)),
      );

  // GH_REPO wins, then the `gh repo set-default` mark; with neither, gh targets the remote itself.
  const ghTargetsRemote = Effect.fn("ghTargetsRemote")(function* (
    cwd: string,
    remoteName: string,
    repository: { readonly nameWithOwner: string | null; readonly host: string | null },
  ) {
    if (parseGhRepositorySelector(process.env.GH_REPO) !== null) {
      return ghSelectorMatchesRepository(process.env.GH_REPO, repository);
    }
    const mark = yield* readConfigValueNullable(cwd, `remote.${remoteName}.gh-resolved`);
    if (mark === "base" || parseGhRepositorySelector(mark) === null) {
      return true;
    }
    return ghSelectorMatchesRepository(mark, repository);
  });

  const resolveBranchHeadContext = Effect.fn("resolveBranchHeadContext")(function* (
    cwd: string,
    details: { branch: string; upstreamRef: string | null },
  ) {
    const branchRemote = yield* readConfigValueNullable(cwd, `branch.${details.branch}.remote`);
    const remoteName = publishedRemoteName(branchRemote);
    const headBranchFromUpstream =
      details.upstreamRef && branchRemote !== "."
        ? extractBranchNameFromRemoteRef(details.upstreamRef, { remoteName })
        : "";
    const headBranch = headBranchFromUpstream.length > 0 ? headBranchFromUpstream : details.branch;
    const shouldProbeLocalBranchSelector =
      headBranchFromUpstream.length === 0 || headBranch === details.branch;

    const [remoteRepository, originRepository] = yield* resolveHeadAndOriginContexts(
      cwd,
      remoteName,
    );

    // With no origin, the only remote is the repository gh targets (unless GH_REPO or
    // `gh repo set-default` names another), so a branch on it is not a fork.
    const isOnlyRemote =
      remoteName !== null &&
      remoteName !== "origin" &&
      originRepository.remoteUrlKey === null &&
      (yield* countRemotes(cwd)) === 1 &&
      (yield* ghTargetsRemote(cwd, remoteName, {
        nameWithOwner: remoteRepository.repositoryNameWithOwner,
        host: remoteRepository.repositoryHost,
      }));
    const isForeignRemote = remoteName !== null && remoteName !== "origin" && !isOnlyRemote;

    const isCrossRepository =
      remoteRepository.repositoryNameWithOwner !== null &&
      originRepository.repositoryNameWithOwner !== null
        ? remoteRepository.repositoryHost !== originRepository.repositoryHost ||
          remoteRepository.repositoryNameWithOwner.toLowerCase() !==
            originRepository.repositoryNameWithOwner.toLowerCase()
        : isForeignRemote && remoteRepository.repositoryNameWithOwner !== null;

    const ownerHeadSelector =
      remoteRepository.ownerLogin && headBranch.length > 0
        ? `${remoteRepository.ownerLogin}:${headBranch}`
        : null;
    const remoteAliasHeadSelector =
      remoteName && headBranch.length > 0 ? `${remoteName}:${headBranch}` : null;
    const shouldProbeRemoteOwnedSelectors = isCrossRepository || isForeignRemote;

    const headSelectors: string[] = [];
    if (isCrossRepository && shouldProbeRemoteOwnedSelectors) {
      appendUnique(headSelectors, ownerHeadSelector);
      appendUnique(
        headSelectors,
        remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
      );
    }
    if (shouldProbeLocalBranchSelector) {
      appendUnique(headSelectors, details.branch);
    }
    appendUnique(headSelectors, headBranch !== details.branch ? headBranch : null);
    if (!isCrossRepository && shouldProbeRemoteOwnedSelectors) {
      appendUnique(headSelectors, ownerHeadSelector);
      appendUnique(
        headSelectors,
        remoteAliasHeadSelector !== ownerHeadSelector ? remoteAliasHeadSelector : null,
      );
    }

    return {
      localBranch: details.branch,
      headBranch,
      headSelectors,
      preferredHeadSelector:
        ownerHeadSelector && isCrossRepository ? ownerHeadSelector : headBranch,
      remoteName,
      headRemoteUrlKey:
        remoteRepository.remoteUrlKey ??
        (remoteName === null ? originRepository.remoteUrlKey : null),
      headRepositoryNameWithOwner: remoteRepository.repositoryNameWithOwner,
      headRepositoryOwnerLogin: remoteRepository.ownerLogin,
      isCrossRepository,
    } satisfies BranchHeadContext;
  });

  const findLatestPrForHeadContext = Effect.fn("findLatestPrForHeadContext")(function* (
    cwd: string,
    headContext: BranchHeadContext,
  ) {
    const parsedByNumber = new Map<number, PullRequestInfo>();

    for (const headSelector of probeableHeadSelectors(headContext.headSelectors)) {
      const stdout = yield* gitHubCli
        .execute({
          cwd,
          args: [
            "pr",
            "list",
            "--head",
            headSelector,
            "--state",
            "all",
            "--limit",
            String(GITHUB_HEAD_BRANCH_PROBE_LIMIT),
            "--json",
            "number,title,url,baseRefName,headRefName,state,mergedAt,updatedAt,isDraft,isCrossRepository,headRepository,headRepositoryOwner",
          ],
        })
        .pipe(Effect.map((result) => result.stdout));

      const raw = stdout.trim();
      if (raw.length === 0) {
        continue;
      }

      const parsedJson = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: (cause) =>
          gitManagerError("findLatestPr", "GitHub CLI returned invalid PR list JSON.", cause),
      });

      for (const pr of parsePullRequestList(parsedJson)) {
        if (!matchesBranchHeadContext(pr, headContext)) {
          continue;
        }
        parsedByNumber.set(pr.number, pr);
      }
    }

    const parsed = Array.from(parsedByNumber.values()).toSorted((a, b) => {
      const left = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const right = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      return right - left;
    });

    const latestOpenPr = parsed.find((pr) => pr.state === "open");
    if (latestOpenPr) {
      return latestOpenPr;
    }
    return parsed[0] ?? null;
  });

  /**
   * True when git has no remote-tracking ref for the branch on any remote, so no PR can exist.
   * `git push` writes the tracking ref even without `-u`; a repo with no remote refs at all keeps the lookup.
   */
  const isUnpublishedBranch = Effect.fn("isUnpublishedBranch")(function* (
    cwd: string,
    headContext: Pick<BranchHeadContext, "headBranch">,
  ) {
    if (headContext.headBranch.length === 0) {
      return false;
    }
    const matchesRef = (pattern: string) =>
      gitCore
        .execute({
          operation: "GitManager.isUnpublishedBranch",
          cwd,
          args: ["for-each-ref", "--count=1", "--format=%(refname)", pattern],
          timeoutMs: 5_000,
        })
        .pipe(Effect.map((result) => result.stdout.trim().length > 0));

    return yield* Effect.all(
      [matchesRef("refs/remotes"), matchesRef(`refs/remotes/*/${headContext.headBranch}`)],
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map(([tracksAnyRemote, tracksThisBranch]) => tracksAnyRemote && !tracksThisBranch),
      Effect.catch(() => Effect.succeed(false)),
    );
  });

  // PR lookups shell out to `gh` (GitHub API), so they refresh on a slower cadence than the
  // 1s status cache. Keys are NUL-joined [cwd, branch, upstreamRef, defaultBranch, epoch]; status invalidation bumps the epoch.
  const prLookupEpochByCwd = new Map<string, number>();
  const prLookupEpoch = (cwd: string) => prLookupEpochByCwd.get(cwd) ?? 0;
  const bumpPrLookupEpoch = (cwd: string) => {
    rememberBounded(prLookupEpochByCwd, cwd, prLookupEpoch(cwd) + 1);
  };
  const prLookupCacheKey = (
    cwd: string,
    details: { branch: string; upstreamRef: string | null; defaultBranch: string | null },
  ) =>
    [
      cwd,
      details.branch,
      details.upstreamRef ?? "",
      details.defaultBranch ?? "",
      String(prLookupEpoch(cwd)),
    ].join("\u0000");
  const prLookupFailureStreakByKey = new Map<string, number>();
  const nextPrLookupFailureTtl = (key: string) => {
    const streak = (prLookupFailureStreakByKey.get(key) ?? 0) + 1;
    rememberBounded(prLookupFailureStreakByKey, key, streak);
    return prLookupFailureTtl(streak);
  };
  const prLookupCache = yield* Cache.makeWith({
    capacity: PR_LOOKUP_CACHE_CAPACITY,
    lookup: (key: string) => {
      const [cwd = "", branch = "", upstreamRef = "", defaultBranch = ""] = key.split("\u0000");
      const details = { branch, upstreamRef: upstreamRef.length > 0 ? upstreamRef : null };
      return Effect.gen(function* () {
        const headContext = yield* resolveBranchHeadContext(cwd, details);
        // A worktree's upstream can name its base rather than its published head.
        if (headContext.headBranch !== details.branch && !headContext.isCrossRepository) {
          const configuredBase = yield* readConfigValueNullable(
            cwd,
            `branch.${branch}.gh-merge-base`,
          );
          const baseRefs = [
            headContext.headBranch,
            `refs/heads/${headContext.headBranch}`,
            `${headContext.remoteName}/${headContext.headBranch}`,
            `refs/remotes/${headContext.remoteName}/${headContext.headBranch}`,
          ];
          if (
            baseRefs.includes(configuredBase ?? "") ||
            isDefaultBranchName(
              headContext.headBranch,
              defaultBranch.length > 0 ? defaultBranch : null,
            )
          )
            return { latest: null, headContext };
        }
        if (
          (details.upstreamRef === null || headContext.remoteName === null) &&
          (yield* isUnpublishedBranch(cwd, headContext))
        ) {
          return { latest: null, headContext };
        }
        const latest = yield* findLatestPrForHeadContext(cwd, headContext);
        return { latest, headContext };
      });
    },
    timeToLive: (exit, key) => {
      if (Exit.isSuccess(exit)) {
        prLookupFailureStreakByKey.delete(key);
        return PR_LOOKUP_CACHE_TTL;
      }
      return nextPrLookupFailureTtl(key);
    },
  });

  // A transient lookup failure (rate limit, network blip) must not clear a known PR badge, so the
  // last successful answer per (cwd, branch) is the fallback, scoped to the same head remote/branch.
  interface LastKnownPr {
    readonly pr: ReturnType<typeof toStatusPr> | null;
    readonly upstreamRef: string | null;
    readonly headBranch: string;
    readonly remoteName: string | null;
    readonly headRemoteUrlKey: string | null;
  }
  const lastKnownPrByBranchKey = new Map<string, LastKnownPr>();
  const resolveLastKnownPr = (
    branchKey: string,
    current: Omit<LastKnownPr, "pr">,
  ): ReturnType<typeof toStatusPr> | null => {
    const lastKnown = lastKnownPrByBranchKey.get(branchKey);
    if (!lastKnown || lastKnown.headBranch !== current.headBranch) {
      return null;
    }
    // Compare only identities known on both sides: a failed git-config read also yields null.
    if (lastKnown.headRemoteUrlKey !== null && current.headRemoteUrlKey !== null) {
      return lastKnown.headRemoteUrlKey === current.headRemoteUrlKey ? lastKnown.pr : null;
    }
    if (
      lastKnown.upstreamRef !== null &&
      current.upstreamRef !== null &&
      lastKnown.remoteName !== null &&
      current.remoteName !== null
    ) {
      return lastKnown.remoteName === current.remoteName ? lastKnown.pr : null;
    }
    return lastKnown.pr;
  };

  const lookupStatusPr = Effect.fn("lookupStatusPr")(function* (
    cwd: string,
    details: {
      branch: string;
      upstreamRef: string | null;
      defaultBranch: string | null;
      isDefaultBranch: boolean;
    },
  ) {
    const branchKey = `${cwd}\u0000${details.branch}`;
    return yield* Cache.get(prLookupCache, prLookupCacheKey(cwd, details)).pipe(
      Effect.map(({ latest, headContext }) => {
        // On the default branch merged/closed matches are reverse-merge history, not this thread's PR.
        const pr =
          latest && !(details.isDefaultBranch && latest.state !== "open")
            ? toStatusPr(latest)
            : null;
        rememberBounded(lastKnownPrByBranchKey, branchKey, {
          pr,
          upstreamRef: details.upstreamRef,
          headBranch: headContext.headBranch,
          remoteName: headContext.remoteName,
          headRemoteUrlKey: headContext.headRemoteUrlKey,
        });
        return pr;
      }),
      Effect.catch((error) =>
        Effect.logWarning("PR lookup failed; keeping last known PR state.").pipe(
          Effect.annotateLogs({
            operation: "lookupStatusPr",
            branch: details.branch,
            errorTag:
              typeof error === "object" && error !== null && "_tag" in error
                ? String(error._tag)
                : typeof error,
          }),
          Effect.andThen(resolveBranchHeadContext(cwd, details)),
          Effect.map((headContext) =>
            resolveLastKnownPr(branchKey, {
              upstreamRef: details.upstreamRef,
              headBranch: headContext.headBranch,
              remoteName: headContext.remoteName,
              headRemoteUrlKey: headContext.headRemoteUrlKey,
            }),
          ),
        ),
      ),
    );
  });

  // Keep bulk sidebar searches from occupying all the git/gh workers.
  const searchPermits = yield* Semaphore.make(4);
  const pullRequestStatus: GitManagerShape["pullRequestStatus"] = ({ cwd }) =>
    searchPermits.withPermits(1)(
      Effect.gen(function* () {
        const root = yield* normalizeStatusCacheKey(cwd);
        const refs = yield* gitCore.checkoutRefs(root);
        if (!refs) return { branch: null, pr: null };
        const pr = yield* lookupStatusPr(root, {
          ...refs,
          isDefaultBranch: isDefaultBranchName(refs.branch, refs.defaultBranch),
        });
        return { branch: refs.branch, pr };
      }),
    );

  const status: GitManagerShape["status"] = Effect.fn("status")(function* (input) {
    const cwd = yield* normalizeStatusCacheKey(input.cwd);
    const passive = input.refreshUpstream === false;
    return yield* Cache.get(
      statusResultCache,
      passive ? `${cwd}${PASSIVE_STATUS_CACHE_KEY_SUFFIX}` : cwd,
    );
  });

  const refreshMissingPullRequest: GitManagerShape["refreshMissingPullRequest"] = Effect.fn(
    "refreshMissingPullRequest",
  )(function* (input) {
    const cwd = yield* normalizeStatusCacheKey(input.cwd);
    // Read the cache keys instead of git status: callers sit on the turn-completion path.
    const prefix = input.branch == null ? `${cwd}\u0000` : `${cwd}\u0000${input.branch}\u0000`;
    const keys = Array.from(yield* Cache.keys(prLookupCache)).filter((key) => {
      if (!key.startsWith(prefix)) return false;
      const [, branch = "", , defaultBranch = ""] = key.split("\u0000");
      return !isDefaultBranchName(branch, defaultBranch.length > 0 ? defaultBranch : null);
    });
    for (const key of keys) {
      // Only a "no PR" answer is dropped; failures keep their backoff entry.
      const settled = yield* Cache.getSuccess(prLookupCache, key);
      if (Option.isSome(settled)) {
        if (isMissingPrLookup(settled.value)) {
          yield* Cache.invalidate(prLookupCache, key);
        }
        continue;
      }
      // A lookup still in flight may have started before the PR existed; drop it once it settles empty.
      yield* Cache.invalidateWhen(prLookupCache, key, isMissingPrLookup).pipe(
        Effect.flatMap((dropped) => (dropped ? invalidateStatusEntries(cwd) : Effect.void)),
        Effect.forkDetach,
      );
    }
    yield* invalidateStatusEntries(cwd);
  });

  const resolvePullRequest: GitManagerShape["resolvePullRequest"] = Effect.fn("resolvePullRequest")(
    function* (input) {
      const pullRequest = yield* gitHubCli
        .getPullRequest({
          cwd: input.cwd,
          reference: normalizePullRequestReference(input.reference),
        })
        .pipe(Effect.map((resolved) => toResolvedPullRequest(resolved)));

      return { pullRequest };
    },
  );

  // `gh pr checkout` can carry tracked edits onto the PR branch or fail midway; refuse up front.
  const ensureNoTrackedChanges = Effect.fn("ensureNoTrackedChanges")(function* (
    cwd: string,
    pullRequestNumber: number,
  ) {
    const trackedChanges = yield* gitCore.execute({
      operation: "GitManager.preparePullRequestThread.trackedChanges",
      cwd,
      args: ["status", "--porcelain", "--untracked-files=no"],
    });
    if (trackedChanges.stdout.trim().length > 0) {
      return yield* gitManagerError(
        "preparePullRequestThread",
        `This repository has uncommitted changes. Commit or stash them before checking out pull request #${pullRequestNumber} here, or use a worktree thread instead.`,
      );
    }
  });

  // `gh pr checkout` already fast-forwarded or failed, so this only reports; never resets.
  const readLocalCheckoutOnPullRequestHead = Effect.fn("readLocalCheckoutOnPullRequestHead")(
    function* (cwd: string, pullRequestNumber: number, headRefOid: string | undefined) {
      const pullRequestHead =
        headRefOid ?? (yield* fetchPullRequestHeadCommit(gitCore.execute, cwd, pullRequestNumber));
      if (pullRequestHead === null) return false;
      return (yield* resolveCommit(gitCore.execute, cwd, "HEAD")) === pullRequestHead;
    },
  );

  const isLocalCheckoutOnPullRequestHead = (
    cwd: string,
    pullRequestNumber: number,
    headRefOid: string | undefined,
  ) =>
    readLocalCheckoutOnPullRequestHead(cwd, pullRequestNumber, headRefOid).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not compare a local checkout with the pull request head", {
          pullRequest: pullRequestNumber,
          error: error.message,
        }).pipe(Effect.as(false)),
      ),
    );

  const preparePullRequestThread: GitManagerShape["preparePullRequestThread"] = Effect.fn(
    "preparePullRequestThread",
  )(function* (input) {
    return yield* Effect.gen(function* () {
      const normalizedReference = normalizePullRequestReference(input.reference);
      const pullRequestSummary = yield* gitHubCli.getPullRequest({
        cwd: input.cwd,
        reference: normalizedReference,
      });
      const pullRequest = toResolvedPullRequest(pullRequestSummary);

      if (input.mode === "local") {
        yield* ensureNoTrackedChanges(input.cwd, pullRequest.number);
        yield* gitHubCli.checkoutPullRequest({
          cwd: input.cwd,
          reference: normalizedReference,
        });
        const details = yield* gitCore.statusDetails(input.cwd);
        yield* configurePullRequestHeadUpstream(
          input.cwd,
          {
            ...pullRequest,
            ...toPullRequestHeadRemoteInfo(pullRequestSummary),
          },
          details.branch ?? pullRequest.headBranch,
        );
        return {
          pullRequest,
          branch: details.branch ?? pullRequest.headBranch,
          worktreePath: null,
          isOnPullRequestHead: yield* isLocalCheckoutOnPullRequestHead(
            input.cwd,
            pullRequest.number,
            pullRequestSummary.headRefOid,
          ),
          checkoutChanged: true,
        };
      }

      // Branch worktree paths name the checkout root, which sits above a nested project's cwd.
      // Comparing against cwd would let the shared checkout pass as another worktree.
      const rootWorktreePath = yield* gitCore
        .execute({
          operation: "GitManager.preparePullRequestThread.worktreeRoot",
          cwd: input.cwd,
          args: ["rev-parse", "--show-toplevel"],
          timeoutMs: 5_000,
        })
        .pipe(
          Effect.flatMap((result) =>
            Effect.tryPromise(() => canonicalizeExistingPath(result.stdout.replace(/\n$/, ""))),
          ),
          Effect.catch(() =>
            Effect.tryPromise(() => canonicalizeExistingPath(input.cwd)).pipe(
              Effect.catch(() => Effect.succeed(input.cwd)),
            ),
          ),
        );

      const pullRequestWithRemoteInfo = {
        ...pullRequest,
        ...toPullRequestHeadRemoteInfo(pullRequestSummary),
      } as const;
      const localBranches = pullRequestWithRemoteInfo.isCrossRepository
        ? new Set(
            (yield* gitCore.execute({
              operation: "GitManager.preparePullRequestThread.localBranches",
              cwd: input.cwd,
              args: ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
              timeoutMs: 5_000,
            })).stdout
              .split("\n")
              .filter((name) => name.length > 0),
          )
        : new Set<string>();
      const localPullRequestBranch = resolvePullRequestWorktreeLocalBranchName(
        pullRequestWithRemoteInfo,
        localBranches,
      );

      // Null unless the checkout's upstream is this PR's head branch.
      const readPullRequestHeadUpstream = Effect.fn("readPullRequestHeadUpstream")(function* (
        worktreePath: string,
      ) {
        const remote = yield* gitCore.readConfigValue(
          worktreePath,
          `branch.${localPullRequestBranch}.remote`,
        );
        const merge = yield* gitCore.readConfigValue(
          worktreePath,
          `branch.${localPullRequestBranch}.merge`,
        );
        return remote && remote !== "." && merge === `refs/heads/${pullRequest.headBranch}`
          ? { remote, merge }
          : null;
      });

      const syncPullRequestTrackingRef = Effect.fn("syncPullRequestTrackingRef")(function* (
        worktreePath: string,
      ) {
        const upstream = yield* readPullRequestHeadUpstream(worktreePath);
        if (upstream !== null) {
          yield* fetchRefCommit(gitCore.execute, worktreePath, upstream.remote, upstream.merge);
        }
      });

      // Resolves null rather than following an upstream that is not this PR's: a branch cut from
      // origin/main would otherwise move onto main and call that the pull request.
      const resolvePullRequestHeadCommit = Effect.fn("resolvePullRequestHeadCommit")(function* (
        worktreePath: string,
      ) {
        const headRefOid = pullRequestSummary.headRefOid;
        // The primary remote can be a fork whose refs/pull/<n> is some other pull request.
        const isExpected = (commit: string | null): commit is string =>
          commit !== null && (headRefOid === undefined || commit === headRefOid);
        const pullRequestRef = yield* fetchPullRequestHeadCommit(
          gitCore.execute,
          worktreePath,
          pullRequest.number,
        );
        if (isExpected(pullRequestRef)) {
          return pullRequestRef;
        }
        const upstream = yield* readPullRequestHeadUpstream(worktreePath);
        if (upstream === null) {
          return null;
        }
        const upstreamHead = yield* fetchRefCommit(
          gitCore.execute,
          worktreePath,
          upstream.remote,
          upstream.merge,
        );
        return isExpected(upstreamHead) ? upstreamHead : null;
      });

      const refreshReusedWorktree = Effect.fn("refreshReusedWorktree")(function* (
        worktreePath: string,
        resetWhenHeadCommit: string | null,
      ) {
        const targetCommit = yield* resolvePullRequestHeadCommit(worktreePath);
        if (targetCommit !== null) {
          return yield* refreshCheckedOutBranch({
            execute: gitCore.execute,
            cwd: worktreePath,
            pullRequestNumber: pullRequest.number,
            targetCommit,
            resetWhenHeadCommit,
          });
        }
        yield* Effect.logWarning("Could not resolve the head of a reused pull request worktree", {
          pullRequest: pullRequest.number,
          worktreePath,
        });
        const headCommit = yield* resolveCommit(gitCore.execute, worktreePath, "HEAD");
        return { moved: false, onTarget: headCommit === pullRequestSummary.headRefOid };
      });

      const reuseExistingWorktree = Effect.fn("reuseExistingWorktree")(function* (
        worktreePath: string,
      ) {
        // Read before the upstream is reconfigured below, which can point it at another ref.
        const publishedHeadCommit = yield* resolvePublishedHeadCommit(
          gitCore.execute,
          worktreePath,
        ).pipe(Effect.orElseSucceed(() => null));
        // Name the branch found for this worktree; its checkout can switch to another branch meanwhile.
        yield* configurePullRequestHeadUpstream(
          worktreePath,
          pullRequestWithRemoteInfo,
          localPullRequestBranch,
        );

        const refreshed = yield* refreshReusedWorktree(worktreePath, publishedHeadCommit).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Failed to refresh a reused pull request worktree", {
              pullRequest: pullRequest.number,
              worktreePath,
              error: error.message,
            }).pipe(Effect.as({ moved: false, onTarget: false })),
          ),
        );
        if (refreshed.moved) {
          // A move through the pull ref leaves the tracking ref behind, which reads as ahead.
          yield* syncPullRequestTrackingRef(worktreePath).pipe(Effect.ignore);
          yield* invalidateStatusResultCache(worktreePath);
        }
        return {
          pullRequest,
          branch: localPullRequestBranch,
          worktreePath,
          isOnPullRequestHead: refreshed.onTarget,
          checkoutChanged: refreshed.moved,
        };
      });

      // Only the pull request's own local branch: a branch sharing just the head's bare name (a
      // fork PR from "main" and the user's own main) is unrelated work. Follow every page, since
      // the default page holds only the first 100 matches.
      const findLocalHeadBranch = Effect.fn("findLocalHeadBranch")(function* (cwd: string) {
        let cursor: number | undefined;
        do {
          const result = yield* gitCore.listBranches({
            cwd,
            query: localPullRequestBranch,
            ...(cursor === undefined ? {} : { cursor }),
          });
          const branch = result.branches.find(
            (candidate) => !candidate.isRemote && candidate.name === localPullRequestBranch,
          );
          if (branch) return branch;
          cursor = result.nextCursor ?? undefined;
        } while (cursor !== undefined);
        return null;
      });

      const existingBranchBeforeFetch = yield* findLocalHeadBranch(input.cwd);
      const existingBranchBeforeFetchPath = existingBranchBeforeFetch?.worktreePath
        ? yield* Effect.tryPromise(() =>
            canonicalizeExistingPath(existingBranchBeforeFetch.worktreePath!),
          ).pipe(Effect.catch(() => Effect.succeed(existingBranchBeforeFetch.worktreePath!)))
        : null;
      if (
        existingBranchBeforeFetch?.worktreePath &&
        existingBranchBeforeFetchPath !== rootWorktreePath
      ) {
        return yield* reuseExistingWorktree(existingBranchBeforeFetch.worktreePath);
      }
      if (existingBranchBeforeFetchPath === rootWorktreePath) {
        return yield* gitManagerError(
          "preparePullRequestThread",
          "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
        );
      }

      // Materializing would force an existing branch onto the head, dropping unpublished commits.
      // Check it out as is, then move it only as far as the reused-worktree refresh allows.
      if (existingBranchBeforeFetch !== null) {
        const worktree = yield* gitCore.createWorktree({
          cwd: input.cwd,
          branch: existingBranchBeforeFetch.name,
          path: null,
        });
        const reused = yield* reuseExistingWorktree(worktree.worktree.path);
        return { ...reused, checkoutChanged: true };
      }

      yield* materializePullRequestHeadBranch(
        input.cwd,
        pullRequestWithRemoteInfo,
        localPullRequestBranch,
      );

      const existingBranchAfterFetch = yield* findLocalHeadBranch(input.cwd);
      const existingBranchAfterFetchPath = existingBranchAfterFetch?.worktreePath
        ? yield* Effect.tryPromise(() =>
            canonicalizeExistingPath(existingBranchAfterFetch.worktreePath!),
          ).pipe(Effect.catch(() => Effect.succeed(existingBranchAfterFetch.worktreePath!)))
        : null;
      if (
        existingBranchAfterFetch?.worktreePath &&
        existingBranchAfterFetchPath !== rootWorktreePath
      ) {
        return yield* reuseExistingWorktree(existingBranchAfterFetch.worktreePath);
      }
      if (existingBranchAfterFetchPath === rootWorktreePath) {
        return yield* gitManagerError(
          "preparePullRequestThread",
          "This PR branch is already checked out in the main repo. Use Local, or switch the main repo off that branch before creating a worktree thread.",
        );
      }

      const worktree = yield* gitCore.createWorktree({
        cwd: input.cwd,
        branch: localPullRequestBranch,
        path: null,
      });
      yield* configurePullRequestHeadUpstream(
        worktree.worktree.path,
        pullRequestWithRemoteInfo,
        worktree.worktree.branch,
      );

      return {
        pullRequest,
        branch: worktree.worktree.branch,
        worktreePath: worktree.worktree.path,
        isOnPullRequestHead: true,
        checkoutChanged: true,
      };
    }).pipe(Effect.ensuring(invalidateStatusResultCache(input.cwd)));
  });

  return {
    pullRequestStatus,
    status,
    refreshMissingPullRequest,
    resolvePullRequest,
    preparePullRequestThread,
  } satisfies GitManagerShape;
});

export const GitManagerLive = Layer.effect(GitManager, makeGitManager());
