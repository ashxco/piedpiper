/**
 * Linked worktree removal that keeps a half-deleted worktree removable and
 * never follows NTFS junctions.
 *
 * Git drops a worktree's metadata even when it fails to delete the folder
 * partway, leaving a folder no repository lists. Git for Windows before 2.54
 * also follows junctions while it deletes a worktree, and deletes what they
 * point to (for example a shared pnpm `node_modules`); later versions skip
 * junctions but leave them, and the folders holding them, behind. Git
 * therefore never deletes the files: this repeats the checks
 * `git worktree remove` makes before deleting (builtin/worktree.c), deletes
 * the folder with Node's recursive `rm`, which unlinks junctions without
 * following them, and only then has Git drop the now-missing worktree's
 * metadata.
 *
 * @module worktreeRemoval
 */
import { Effect, FileSystem, Option, Path } from "effect";

import { GitCommandError } from "@piedpiper/contracts";

import type { GitCoreShape } from "./Services/GitCore.ts";

const STATUS_CHECK_MAX_BYTES = 64 * 1024;
const INDEX_LIST_MAX_BYTES = 64 * 1024 * 1024;
// Git's own removal and the checks that mirror it share one bound.
export const WORKTREE_REMOVE_TIMEOUT_MS = 5 * 60_000;
// Git's untracked-file refusal honors `status.showUntrackedFiles=no`, which would delete them.
const STATUS_CONFIG_ARGS = ["-c", "status.showUntrackedFiles=normal"] as const;

export const removeLinkedWorktree = Effect.fn("removeLinkedWorktree")(function* (input: {
  readonly operation: string;
  readonly cwd: string;
  /** Absolute path of the worktree to remove. */
  readonly worktreePath: string;
  readonly force: boolean;
  readonly platform: NodeJS.Platform;
  readonly execute: GitCoreShape["execute"];
  /** Runs the final `git` command in `cwd`, which is not always `input.cwd`. */
  readonly run: (args: ReadonlyArray<string>, cwd: string) => Effect.Effect<void, GitCommandError>;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Deleting through a symlink would only unlink the alias and leave the checkout.
  const worktreePath = yield* fileSystem
    .realPath(input.worktreePath)
    .pipe(Effect.orElseSucceed(() => input.worktreePath));
  const gitFile = path.join(worktreePath, ".git");
  const linked = yield* fileSystem.stat(gitFile).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false),
  );
  if (!linked) {
    return yield* input.run(
      [
        ...STATUS_CONFIG_ARGS,
        "worktree",
        "remove",
        ...(input.force ? ["--force"] : []),
        "--",
        worktreePath,
      ],
      input.cwd,
    );
  }

  // Git's own refusals, worded the way it prints them.
  const refuse = (message: string, cause?: unknown) =>
    new GitCommandError({
      operation: input.operation,
      command: "git worktree remove",
      cwd: input.cwd,
      detail: `fatal: ${message}`,
      ...(cause === undefined ? {} : { cause }),
    });
  const gitOutput = (cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    input
      .execute({
        operation: input.operation,
        cwd,
        args,
        maxOutputBytes: INDEX_LIST_MAX_BYTES,
        timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
        ...(env === undefined ? {} : { env }),
      })
      .pipe(Effect.map((result) => result.stdout));
  // Windows paths ignore case. Elsewhere two repositories' paths can differ only in case,
  // so the files themselves are compared.
  const samePath =
    input.platform === "win32"
      ? (left: string, right: string) =>
          Effect.all([fileSystem.realPath(left), fileSystem.realPath(right)]).pipe(
            Effect.map(([a, b]) => a.toLowerCase() === b.toLowerCase()),
            Effect.orElseSucceed(() => false),
          )
      : (left: string, right: string) =>
          Effect.all([fileSystem.stat(left), fileSystem.stat(right)]).pipe(
            Effect.map(
              ([a, b]) =>
                a.dev === b.dev &&
                Option.isSome(a.ino) &&
                a.ino.value === Option.getOrUndefined(b.ino),
            ),
            Effect.orElseSucceed(() => false),
          );

  // A registered worktree of this repository: its `.git` file names an admin
  // directory under the common `worktrees/`, whose `gitdir` points back.
  const notAWorktree = refuse(`'${worktreePath}' is not a working tree`);
  const adminDir = path.resolve(
    worktreePath,
    (yield* gitOutput(worktreePath, ["rev-parse", "--absolute-git-dir"]).pipe(
      Effect.mapError(() => notAWorktree),
    )).replace(/\n$/, ""),
  );
  // Git reports a relative common dir against the physical cwd, not a symlinked one.
  const reportedCommonDir = (yield* gitOutput(input.cwd, [
    "rev-parse",
    "--git-common-dir",
  ])).replace(/\n$/, "");
  const commonDir = path.isAbsolute(reportedCommonDir)
    ? reportedCommonDir
    : path.resolve(
        yield* fileSystem.realPath(input.cwd).pipe(Effect.orElseSucceed(() => input.cwd)),
        reportedCommonDir,
      );
  const pointsBack = yield* fileSystem.readFileString(path.join(adminDir, "gitdir")).pipe(
    // Folders, not `.git` files: a hard-linked copy of the checkout shares its `.git` file.
    Effect.flatMap((gitdir) => {
      const backlink = path.resolve(adminDir, gitdir.trim());
      return path.basename(backlink) === ".git"
        ? samePath(path.dirname(backlink), worktreePath)
        : Effect.succeed(false);
    }),
    Effect.orElseSucceed(() => false),
  );
  if (
    !pointsBack ||
    !(yield* samePath(path.dirname(adminDir), path.join(commonDir, "worktrees")))
  ) {
    return yield* notAWorktree;
  }

  // Git counts the lock file's existence as a lock; a single `--force` never removes a locked
  // worktree, and anything but a confirmed absence refuses.
  const lockFile = path.join(adminDir, "locked");
  const locked = yield* fileSystem.stat(lockFile).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(false)
        : Effect.fail(refuse(`cannot inspect the lock of '${worktreePath}'`, error)),
    ),
  );
  if (locked) {
    const reason = (yield* fileSystem.readFileString(lockFile).pipe(Effect.option)).pipe(
      Option.map((text) => text.trim()),
      Option.getOrElse(() => ""),
    );
    return yield* refuse(
      reason === ""
        ? "cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first"
        : `cannot remove a locked working tree, lock reason: ${reason}\nuse 'remove -f -f' to override or unlock first`,
    );
  }

  if (!input.force) {
    // Bound like Git's own check, so `core.worktree` can't point it elsewhere.
    const boundEnv = { GIT_DIR: gitFile, GIT_WORK_TREE: worktreePath };
    const submodules = refuse("working trees containing submodules cannot be moved or removed");
    // An unreadable path counts as present, so a doubt refuses.
    const present = (target: string) =>
      fileSystem.exists(target).pipe(Effect.orElseSucceed(() => true));
    if (yield* present(path.join(adminDir, "modules"))) return yield* submodules;
    const index = yield* gitOutput(worktreePath, ["ls-files", "--stage", "-z"], boundEnv);
    for (const entry of index.split("\0")) {
      if (!entry.startsWith("160000 ")) continue;
      const submodule = entry.slice(entry.indexOf("\t") + 1);
      // Git status ignores files placed in an uninitialized gitlink. Only a
      // missing or empty directory is safe to remove without confirmation.
      if (!submodule || submodule.includes("\uFFFD")) return yield* submodules;
      const empty = yield* fileSystem.readDirectory(path.join(worktreePath, submodule)).pipe(
        Effect.map((files) => files.length === 0),
        Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound")),
      );
      if (!empty) return yield* submodules;
    }
    // A single path suffices. Keep the complete index read above for submodule checks.
    const status = yield* input.execute({
      operation: input.operation,
      cwd: worktreePath,
      args: [
        ...STATUS_CONFIG_ARGS,
        "status",
        "--porcelain",
        "--untracked-files=normal",
        "--ignore-submodules=none",
      ],
      env: boundEnv,
      maxOutputBytes: STATUS_CHECK_MAX_BYTES,
      truncateOutputAtMaxBytes: true,
      timeoutMs: WORKTREE_REMOVE_TIMEOUT_MS,
    });
    if (status.stdout !== "" || status.stdoutTruncated || status.stderrTruncated) {
      return yield* refuse(
        `'${worktreePath}' contains modified or untracked files, use --force to delete it`,
      );
    }
  }

  // A file held open can stop the delete partway, so `.git` goes last and a retry still
  // finds the worktree. Node's recursive `rm` reports the first error while sibling
  // deletes still run, so `.git` must not be among them.
  const gitFileContents = yield* fileSystem
    .readFileString(gitFile)
    .pipe(Effect.mapError(() => notAWorktree));
  const failedToDelete = (cause: unknown) => refuse(`failed to delete '${worktreePath}'`, cause);
  for (const name of yield* fileSystem
    .readDirectory(worktreePath)
    .pipe(Effect.mapError(failedToDelete))) {
    if (name === ".git") continue;
    yield* fileSystem
      .remove(path.join(worktreePath, name), { recursive: true })
      .pipe(Effect.mapError(failedToDelete));
  }
  yield* fileSystem.remove(gitFile).pipe(Effect.mapError(failedToDelete));
  yield* fileSystem.remove(worktreePath, { recursive: true }).pipe(
    Effect.tapError(() => fileSystem.writeFileString(gitFile, gitFileContents).pipe(Effect.ignore)),
    Effect.mapError(failedToDelete),
  );
  // The folder is gone, so Git only drops the worktree's metadata. The caller's `cwd` may
  // have been inside it; the common Git directory survives, and is named explicitly
  // because `safe.bareRepository=explicit` refuses to discover it.
  return yield* input.run(
    [
      `--git-dir=${commonDir}`,
      "worktree",
      "remove",
      ...(input.force ? ["--force"] : []),
      "--",
      worktreePath,
    ],
    commonDir,
  );
});
