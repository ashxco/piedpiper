import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { expect } from "vitest";

import { AsarSafeFileSystemLive } from "./AsarSafeFileSystem.ts";

const TestLayer = AsarSafeFileSystemLive.pipe(Layer.provideMerge(NodeServices.layer));

it.layer(TestLayer)("AsarSafeFileSystem", (it) => {
  // Plain Node has no `original-fs`; the Electron path is exercised by the desktop app only.
  it.effect("keeps recursive and plain deletes working outside Electron", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "asar-safe-fs-" });
      const folder = path.join(root, "node_modules", "pkg");
      yield* fileSystem.makeDirectory(folder, { recursive: true });
      yield* fileSystem.writeFileString(path.join(folder, "app.asar"), "not an archive");
      yield* fileSystem.writeFileString(path.join(root, "file.txt"), "text");

      yield* fileSystem.remove(path.join(root, "file.txt"));
      yield* fileSystem.remove(path.join(root, "node_modules"), { recursive: true });

      expect(yield* fileSystem.readDirectory(root)).toEqual([]);
      const missing = yield* Effect.flip(
        fileSystem.remove(path.join(root, "missing"), { recursive: true }),
      );
      expect(missing.reason._tag).toBe("NotFound");
    }),
  );
});
