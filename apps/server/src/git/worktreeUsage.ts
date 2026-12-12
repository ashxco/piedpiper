import { isInWorktree } from "@piedpiper/shared/path";
import { Effect, FileSystem } from "effect";
import { isNetworkPath } from "../open.ts";

/** Check both spellings. An alias in the checkout is removed too, even if it points outside. */
export const worktreeInUse = Effect.fn("worktreeInUse")(function* (
  path: string,
  roots: ReadonlySet<string>,
) {
  for (const root of roots) {
    if (isInWorktree(path, root)) return true;
  }
  const fs = yield* FileSystem.FileSystem;
  // Do not initiate connections to network shares to resolve stored paths.
  const resolve = (value: string) =>
    isNetworkPath(value)
      ? Effect.succeed(value)
      : fs.realPath(value).pipe(Effect.orElseSucceed(() => value));
  const target = yield* resolve(path);
  const matches = yield* Effect.forEach(
    roots,
    (root) => resolve(root).pipe(Effect.map((real) => isInWorktree(target, real))),
    { concurrency: 4 },
  );
  return matches.some(Boolean);
});
