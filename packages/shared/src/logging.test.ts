import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, vi } from "vitest";

import { RotatingFileSink, makeAsyncRotatingFileSink, parseBackupIndex } from "./logging";

const tempRoots: Array<string> = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piedpiper-shared-logging-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseBackupIndex", () => {
  it("accepts only canonical integer suffixes", () => {
    assert.strictEqual(parseBackupIndex("app.log.12", "app.log"), 12);
    assert.isUndefined(parseBackupIndex("app.log.0x20", "app.log"));
    assert.isUndefined(parseBackupIndex("app.log.1e3", "app.log"));
    assert.isUndefined(parseBackupIndex("app.log.012", "app.log"));
    assert.isUndefined(parseBackupIndex("app.log. 5", "app.log"));
    assert.isUndefined(parseBackupIndex("other.log.5", "app.log"));
  });
});

describe("RotatingFileSink prune", () => {
  it("keeps sibling files whose suffix only coerces to a number", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "desktop-main.log");
    for (const suffix of ["0x20", "1e3", "5"]) {
      fs.writeFileSync(`${logPath}.${suffix}`, "x");
    }

    const sink = new RotatingFileSink({ filePath: logPath, maxBytes: 100, maxFiles: 2 });
    assert.isDefined(sink);

    assert.isTrue(fs.existsSync(`${logPath}.0x20`));
    assert.isTrue(fs.existsSync(`${logPath}.1e3`));
    assert.isFalse(fs.existsSync(`${logPath}.5`));
  });
});

/** Makes moving the active log fail, as a lock held by another process does on Windows. */
function failActiveLogRename(filePath: string): void {
  const locked = Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
  const renameSync = fs.renameSync.bind(fs);
  vi.spyOn(fs, "renameSync").mockImplementation((source, target) => {
    if (source === filePath) throw locked;
    renameSync(source, target);
  });
  const rename = fs.promises.rename.bind(fs.promises);
  vi.spyOn(fs.promises, "rename").mockImplementation(async (source, target) => {
    if (source === filePath) throw locked;
    await rename(source, target);
  });
}

describe("RotatingFileSink rotation", () => {
  it("keeps earlier backups while the active log cannot be renamed", () => {
    const filePath = path.join(makeTempDir(), "locked.log");
    fs.writeFileSync(`${filePath}.1`, "previous");
    fs.writeFileSync(`${filePath}.2`, "oldest");
    const sink = new RotatingFileSink({ filePath, maxBytes: 4, maxFiles: 2 });
    failActiveLogRename(filePath);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      sink.write("12345\n");
    }

    assert.strictEqual(fs.readFileSync(`${filePath}.1`, "utf8"), "previous");
    assert.strictEqual(fs.readFileSync(`${filePath}.2`, "utf8"), "oldest");
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "12345\n".repeat(3));
  });

  it("keeps a log left staged by an interrupted rotation as a backup", () => {
    const filePath = path.join(makeTempDir(), "staged.log");
    fs.writeFileSync(filePath, "active");
    fs.writeFileSync(`${filePath}.rotating`, "staged");
    fs.writeFileSync(`${filePath}.1`, "previous");
    const sink = new RotatingFileSink({ filePath, maxBytes: 8, maxFiles: 3 });

    sink.write("12345\n");

    assert.strictEqual(fs.readFileSync(`${filePath}.1`, "utf8"), "active");
    assert.strictEqual(fs.readFileSync(`${filePath}.2`, "utf8"), "staged");
    assert.strictEqual(fs.readFileSync(`${filePath}.3`, "utf8"), "previous");
    assert.strictEqual(fs.existsSync(`${filePath}.rotating`), false);
    assert.strictEqual(fs.readFileSync(filePath, "utf8"), "12345\n");
  });
});

describe("makeAsyncRotatingFileSink", () => {
  it.effect("keeps earlier backups while the active log cannot be renamed", () =>
    Effect.gen(function* () {
      const filePath = path.join(makeTempDir(), "locked.log");
      fs.writeFileSync(filePath, "12345\n");
      fs.writeFileSync(`${filePath}.1`, "previous");
      fs.writeFileSync(`${filePath}.2`, "oldest");
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 4, maxFiles: 2 });
      failActiveLogRename(filePath);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = yield* Effect.result(sink.write("12345\n"));
        assert.strictEqual(result._tag, "Failure");
      }

      assert.strictEqual(fs.readFileSync(`${filePath}.1`, "utf8"), "previous");
      assert.strictEqual(fs.readFileSync(`${filePath}.2`, "utf8"), "oldest");
    }),
  );

  it.effect("keeps a log left staged by an interrupted rotation as a backup", () =>
    Effect.gen(function* () {
      const filePath = path.join(makeTempDir(), "staged.log");
      fs.writeFileSync(filePath, "active");
      fs.writeFileSync(`${filePath}.rotating`, "staged");
      fs.writeFileSync(`${filePath}.1`, "previous");
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 8, maxFiles: 3 });

      yield* sink.write("12345\n");

      assert.strictEqual(fs.readFileSync(`${filePath}.1`, "utf8"), "active");
      assert.strictEqual(fs.readFileSync(`${filePath}.2`, "utf8"), "staged");
      assert.strictEqual(fs.readFileSync(`${filePath}.3`, "utf8"), "previous");
      assert.strictEqual(fs.existsSync(`${filePath}.rotating`), false);
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "12345\n");
    }),
  );

  it.effect("serializes concurrent appends across rotation and resumes an existing file", () =>
    Effect.gen(function* () {
      const dir = makeTempDir();
      const filePath = path.join(dir, "async.log");
      fs.writeFileSync(`${filePath}.50`, "obsolete");
      fs.writeFileSync(`${filePath}.0x20`, "unrelated");
      const lines = Array.from(
        { length: 100 },
        (_, index) => `${index.toString().padStart(3, "0")}\n`,
      );
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 32, maxFiles: 30 });
      yield* Effect.forEach(lines, (line) => sink.write(line), {
        concurrency: "unbounded",
        discard: true,
      });
      const resumed = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 32, maxFiles: 30 });
      yield* resumed.write("100\n");

      assert.isFalse(fs.existsSync(`${filePath}.50`));
      assert.isTrue(fs.existsSync(`${filePath}.0x20`));
      const backups = fs
        .readdirSync(dir)
        .map((name) => ({ name, index: parseBackupIndex(name, "async.log") }))
        .filter((entry): entry is { name: string; index: number } => entry.index !== undefined)
        .toSorted((left, right) => right.index - left.index)
        .map((entry) => entry.name);
      const contents = [...backups, "async.log"].map((name) =>
        fs.readFileSync(path.join(dir, name), "utf8"),
      );
      assert.isTrue(contents.every((chunk) => Buffer.byteLength(chunk) <= 32));
      assert.strictEqual(contents.join(""), lines.join("") + "100\n");
    }),
  );

  it.effect("keeps at most maxFiles backups", () =>
    Effect.gen(function* () {
      const dir = makeTempDir();
      const filePath = path.join(dir, "cap.log");
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 4, maxFiles: 2 });
      for (let index = 0; index < 6; index += 1) {
        yield* sink.write(`${index}${index}${index}\n`);
      }
      assert.deepStrictEqual(fs.readdirSync(dir).toSorted(), ["cap.log", "cap.log.1", "cap.log.2"]);
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "555\n");
      assert.strictEqual(fs.readFileSync(`${filePath}.2`, "utf8"), "333\n");
    }),
  );

  it.effect("reports a failed append and recovers on the next write", () =>
    Effect.gen(function* () {
      const dir = makeTempDir();
      const filePath = path.join(dir, "blocked.log");
      const sink = yield* makeAsyncRotatingFileSink({ filePath, maxBytes: 64, maxFiles: 2 });
      // A directory where the file should be makes appends fail.
      fs.mkdirSync(filePath);
      const failed = yield* Effect.result(sink.write("lost\n"));
      assert.strictEqual(failed._tag, "Failure");
      fs.rmdirSync(filePath);
      yield* sink.write("kept\n");
      assert.strictEqual(fs.readFileSync(filePath, "utf8"), "kept\n");
    }),
  );

  it.effect("fails on invalid configuration", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        makeAsyncRotatingFileSink({
          filePath: path.join(makeTempDir(), "x.log"),
          maxBytes: 0,
          maxFiles: 1,
        }),
      );
      assert.strictEqual(result._tag, "Failure");
    }),
  );
});
