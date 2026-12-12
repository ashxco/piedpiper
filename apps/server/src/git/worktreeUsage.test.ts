import { join } from "node:path";
import { symlink } from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { worktreeInUse } from "./worktreeUsage.ts";

it.effect("protects a checkout used through an alias in either direction", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const checkout = join(root, "checkout");
    const nested = join(checkout, "nested");
    const alias = join(root, "alias");
    yield* fs.makeDirectory(nested, { recursive: true });
    yield* Effect.promise(() => symlink(checkout, alias, "junction"));
    assert.isTrue(yield* worktreeInUse(checkout, new Set([join(alias, "nested")])));
    assert.isTrue(yield* worktreeInUse(alias, new Set([nested])));
    assert.isFalse(yield* worktreeInUse(alias, new Set([root, checkout + "2"])));
    assert.isTrue(yield* worktreeInUse("C:/work/tree", new Set(["c:/work/TREE/src"])));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
