import type * as NodeFS from "node:fs";

import { Effect, FileSystem, Layer, PlatformError } from "effect";

const errorTag = (code: unknown): PlatformError.SystemErrorTag => {
  switch (code) {
    case "ENOENT":
      return "NotFound";
    case "EACCES":
    case "EPERM":
      return "PermissionDenied";
    case "EEXIST":
      return "AlreadyExists";
    case "EISDIR":
    case "ENOTDIR":
    case "ELOOP":
      return "BadResource";
    case "EBUSY":
      return "Busy";
    default:
      return "Unknown";
  }
};

/**
 * Under Electron, `node:fs` treats `.asar` files as folders and never unlinks them, so a recursive
 * delete of a folder holding one (Electron in a worktree's `node_modules`) fails partway with
 * ENOTEMPTY. The desktop app runs this server with ELECTRON_RUN_AS_NODE, so recursive deletes go
 * through `original-fs`, Electron's unpatched fs; plain Node and Bun have none and keep their own.
 */
export const AsarSafeFileSystemLive = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const originalFs = process.getBuiltinModule("original-fs") as typeof NodeFS | undefined;
    if (originalFs === undefined) return fileSystem;
    return FileSystem.make({
      ...fileSystem,
      remove: (path, options) =>
        options?.recursive
          ? Effect.tryPromise({
              try: () =>
                originalFs.promises.rm(path, { recursive: true, force: options.force ?? false }),
              catch: (cause) =>
                PlatformError.systemError({
                  _tag: errorTag(
                    cause instanceof Error && "code" in cause ? cause.code : undefined,
                  ),
                  module: "FileSystem",
                  method: "remove",
                  pathOrDescriptor: path,
                  cause,
                }),
            })
          : fileSystem.remove(path, options),
    });
  }),
);
