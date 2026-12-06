// @effect-diagnostics nodeBuiltinImport:off -- the fake CLI and its leftover child are real processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  ClaudeDescendantTracker,
  claudeDescendants,
  claudeRowsWithMarker,
  parseClaudeMarkedPids,
  claudeExitMessageWithStderr,
  parseClaudeProcessTable,
  claudeProcessGroupSpawnerFor,
  makeClaudeProcessGroupSpawner,
  redactClaudeStderr,
  signalClaudeProcessGroup,
} from "./claudeProcessGroup.ts";

/** Keeps a node process alive until it is killed. */
const IDLE_SCRIPT = "setInterval(Boolean, 1000)";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Writes an executable stand-in for the Claude CLI next to a FIFO the leftover child holds open. */
function fakeClaudeCli(script: string): { readonly cli: string; readonly dir: string } {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pp-claude-cli-"));
  const cli = NodePath.join(dir, "claude");
  NodeFS.writeFileSync(cli, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "alive")]);
  cleanups.push(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  return { cli, dir };
}

/** The FIFO's reader sees end-of-file once every process holding it open has died. */
function watchAlive(dir: string): {
  readonly started: Promise<void>;
  readonly stopped: Promise<void>;
} {
  const alive = NodeFS.createReadStream(NodePath.join(dir, "alive"));
  const started = new Promise<void>((resolve) => alive.once("open", () => resolve()));
  const stopped = new Promise<void>((resolve) => alive.once("close", () => resolve()));
  alive.resume();
  return { started, stopped };
}

describe("redactClaudeStderr", () => {
  it("masks keys, bearer tokens and secret env assignments", () => {
    expect(
      redactClaudeStderr(
        [
          "using key sk-ant-api03-abcDEF_123",
          "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload",
          "retrying with bearer abcdefghijklmnop",
          'ANTHROPIC_AUTH_TOKEN="hunter2 quoted" GITHUB_TOKEN=ghp_xyz',
          "max_tokens: 5",
        ].join("\n"),
      ),
    ).toBe(
      [
        "using key sk-ant-[redacted]",
        "Authorization: Bearer [redacted]",
        "retrying with bearer [redacted]",
        "ANTHROPIC_AUTH_TOKEN=[redacted] GITHUB_TOKEN=[redacted]",
        "max_tokens: 5",
      ].join("\n"),
    );
  });

  it("masks lowercase and compound credential keys", () => {
    expect(
      redactClaudeStderr(
        'oauth refresh failed: client_secret=client-value refresh_token=refresh-value {"client_secret":"json-value"} clientSecret: camel-value X-Auth-Token: header-value max_tokens=4096',
      ),
    ).toBe(
      'oauth refresh failed: client_secret=[redacted] refresh_token=[redacted] {"client_secret":"[redacted]"} clientSecret: [redacted] X-Auth-Token: [redacted] max_tokens=4096',
    );
    expect(
      redactClaudeStderr(
        [
          "x-api-key: abc123",
          "password=hunter2",
          "credentials='a b'",
          '{"refresh_token":"code \\"value"}',
          '{"authorization":"Basic abc"}',
        ].join("\n"),
      ),
    ).toBe(
      [
        "x-api-key: [redacted]",
        "password=[redacted]",
        "credentials=[redacted]",
        '{"refresh_token":"[redacted]"}',
        '{"authorization":"[redacted]"}',
      ].join("\n"),
    );
  });

  it("masks JSON that was stringified into an error body", () => {
    expect(
      redactClaudeStderr(
        String.raw`body: "{\"refresh_token\":\"abc123\",\"client_secret\":\"s\\\"tail\",\"max_tokens\":5}"`,
      ),
    ).toBe(
      String.raw`body: "{\"refresh_token\":\"[redacted]\",\"client_secret\":\"[redacted]\",\"max_tokens\":5}"`,
    );
  });

  it("masks credential keys with a suffix in any case, leaving token counts alone", () => {
    expect(
      redactClaudeStderr(
        "secret_key=abc aws_secret_access_key=abc password_hash=abc api_key_id: abc token_count=5",
      ),
    ).toBe(
      "secret_key=[redacted] aws_secret_access_key=[redacted] password_hash=[redacted] api_key_id: [redacted] token_count=5",
    );
  });

  it("does not stop a quoted assignment at an escaped quote", () => {
    expect(redactClaudeStderr(String.raw`token="ab\"cd-tail" next=1`)).toBe(
      "token=[redacted] next=1",
    );
    expect(redactClaudeStderr(String.raw`API_KEY_X='ab\'cd-tail' next=1`)).toBe(
      "API_KEY_X=[redacted] next=1",
    );
  });

  it("masks compound authorization keys and keeps the scheme", () => {
    expect(
      redactClaudeStderr(
        [
          '{"proxy-authorization":"Basic abc"}',
          '{"Proxy-Authorization":"abc"}',
          '{"x_authorization":"abc"}',
          "proxy_authorization=abc",
          "x_authorization: abc",
          "Proxy-Authorization: Basic abc",
          'authorization: "Bearer abc def"',
        ].join("\n"),
      ),
    ).toBe(
      [
        '{"proxy-authorization":"[redacted]"}',
        '{"Proxy-Authorization":"[redacted]"}',
        '{"x_authorization":"[redacted]"}',
        "proxy_authorization=[redacted]",
        "x_authorization: [redacted]",
        "Proxy-Authorization: Basic [redacted]",
        "authorization: [redacted]",
      ].join("\n"),
    );
  });

  it("masks values cut off by the CLI's death and bare numbers, within their line", () => {
    expect(
      redactClaudeStderr(
        ['{"password":"unterminated', '{"token": 123456}', 'token="half', "next line"].join("\n"),
      ),
    ).toBe(
      ['{"password":"[redacted]"', '{"token": [redacted]}', "token=[redacted]", "next line"].join(
        "\n",
      ),
    );
  });

  it("keeps suffixed uppercase keys masked and token counts readable", () => {
    expect(
      redactClaudeStderr(
        "GITHUB_TOKEN_V2=abc MAX_TOKENS=5 max_tokens=4096 output_tokens: 7 tokens: 9 tokenizer=x",
      ),
    ).toBe(
      "GITHUB_TOKEN_V2=[redacted] MAX_TOKENS=[redacted] max_tokens=4096 output_tokens: 7 tokens: 9 tokenizer=x",
    );
  });
});

describe("claudeExitMessageWithStderr", () => {
  it("appends the tail only to a bare exited-with-code message", () => {
    expect(claudeExitMessageWithStderr("Claude Code process exited with code 1", "boom")).toBe(
      "Claude Code process exited with code 1. stderr: boom",
    );
    expect(
      claudeExitMessageWithStderr("Claude Code process exited with code 1. stderr: own", "boom"),
    ).toBe("Claude Code process exited with code 1. stderr: own");
    expect(claudeExitMessageWithStderr("Claude runtime stream failed.", "boom")).toBe(
      "Claude runtime stream failed.",
    );
    expect(claudeExitMessageWithStderr("Claude Code process exited with code 1", "  ")).toBe(
      "Claude Code process exited with code 1",
    );
    expect(
      claudeExitMessageWithStderr("exited with code 2", `${"x".repeat(600)}end`).endsWith(
        `stderr: ${"x".repeat(497)}end`,
      ),
    ).toBe(true);
  });
});

describe("claude process tree", () => {
  it("parses ps rows and walks descendants without revisiting a pid", () => {
    const rows = parseClaudeProcessTable(
      [
        "  10     1    10 Thu Nov 19 10:00:00 2026",
        "  11    10    10 Thu Nov 19 10:00:01 2026",
        "  12    11    12 Thu Nov 19 10:00:02 2026",
        "  13    12    12 Thu Nov 19 10:00:03 2026",
        "  20     1    20 Thu Nov 19 10:00:04 2026",
        "garbage",
      ].join("\n"),
    );
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ pid: 10, ppid: 1, pgid: 10, started: "Thu Nov 19 10:00:00 2026" });
    expect(
      claudeDescendants(rows, [10])
        .map((row) => row.pid)
        .toSorted(),
    ).toEqual([11, 12, 13]);
    expect(claudeDescendants(rows, [12]).map((row) => row.pid)).toEqual([13]);
  });
});

const trackerRow = (pid: number, ppid: number, started = `start-${pid}`) => ({
  pid,
  ppid,
  pgid: pid,
  started,
});
const trackedPids = (tracker: ClaudeDescendantTracker) =>
  tracker.trackedRows.map((entry) => entry.pid).toSorted();

describe("ClaudeDescendantTracker", () => {
  const cli = trackerRow(10, 1);

  it("forgets jobs that have ended, so a reused pid is never a root", () => {
    const tracker = new ClaudeDescendantTracker(10);
    tracker.record({ readId: 1, rows: [cli, trackerRow(11, 10), trackerRow(12, 11)] }, true);
    expect(trackedPids(tracker)).toEqual([11, 12]);
    // 11 ended; its pid now belongs to an unrelated process with a child of its own.
    tracker.record(
      { readId: 2, rows: [cli, trackerRow(12, 1), trackerRow(11, 1, "later"), trackerRow(30, 11)] },
      true,
    );
    expect(trackedPids(tracker)).toEqual([12]);
  });

  it("keeps what it tracked through a failed (empty) read", () => {
    const tracker = new ClaudeDescendantTracker(10);
    tracker.record({ readId: 1, rows: [cli, trackerRow(11, 10)] }, true);
    tracker.record({ readId: 2, rows: [] }, true);
    expect(trackedPids(tracker)).toEqual([11]);
  });

  it("ignores a table read before one it already applied", () => {
    const tracker = new ClaudeDescendantTracker(10);
    tracker.record({ readId: 2, rows: [cli, trackerRow(11, 10), trackerRow(12, 10)] }, true);
    // Started earlier and finished later: it predates job 12, which must not be forgotten.
    tracker.record({ readId: 1, rows: [cli, trackerRow(11, 10)] }, true);
    expect(trackedPids(tracker)).toEqual([11, 12]);
  });
});

const rowStartedAt = (pid: number, ppid: number, second: number) => ({
  pid,
  ppid,
  pgid: pid,
  started: `Thu Nov 19 10:00:${String(second).padStart(2, "0")} 2026`,
});

describe("ClaudeDescendantTracker.startedSince", () => {
  it("lists what started no earlier than the CLI and is not in its tree", () => {
    const tracker = new ClaudeDescendantTracker(10);
    const cli = rowStartedAt(10, 1, 5);
    // Nothing is known about the CLI's start until a table lists it.
    expect(tracker.startedSince({ readId: 1, rows: [rowStartedAt(20, 1, 9)] })).toEqual([]);
    tracker.record({ readId: 2, rows: [cli, rowStartedAt(11, 10, 6)] }, true);
    const read = {
      readId: 3,
      rows: [
        cli,
        rowStartedAt(11, 10, 6),
        rowStartedAt(20, 1, 4),
        rowStartedAt(21, 1, 5),
        rowStartedAt(22, 1, 9),
      ],
    };
    expect(tracker.startedSince(read).map((row) => row.pid)).toEqual([21, 22]);
  });

  it("falls back to the spawn time when no table listed the CLI, and returns it from stopLeftovers", () => {
    const spawnedAtMs = Date.parse("Thu Nov 19 10:00:05 2026");
    const tracker = new ClaudeDescendantTracker(10, spawnedAtMs);
    const rows = [
      rowStartedAt(20, 1, 3),
      rowStartedAt(21, 1, 4),
      rowStartedAt(22, 1, 9),
      { ...rowStartedAt(23, 1, 9), started: "?" },
    ];
    // One second of slack: `lstart` has whole seconds.
    expect(tracker.stopLeftovers({ readId: 1, rows }).map((row) => row.pid)).toEqual([21, 22]);
  });
});

describe("claude CLI marker", () => {
  it("reads the pids whose ps -E line carries the marker as a whole word", () => {
    const marker = "PIEDPIPER_CLAUDE_CLI=abc";
    const table = [
      "  41 sleep 600 HOME=/Users/me PIEDPIPER_CLAUDE_CLI=abc PATH=/bin",
      "  42 sleep 600 PIEDPIPER_CLAUDE_CLI=abcd",
      "  43 echo PIEDPIPER_CLAUDE_CLI=other",
      "",
    ].join("\n");
    expect([...parseClaudeMarkedPids(table, marker)]).toEqual([41]);
  });

  it.skipIf(process.platform === "win32")(
    "finds a running process by the marker in its launch environment",
    async () => {
      const marker = `PIEDPIPER_CLAUDE_CLI=test-${process.pid}-${Date.now()}`;
      const [name, value] = marker.split("=") as [string, string];
      const spawn = (env: NodeJS.ProcessEnv) => {
        // Not `sleep`: macOS hides the environment of Apple's own binaries.
        const child = NodeChildProcess.spawn(process.execPath, ["-e", IDLE_SCRIPT], {
          env,
          stdio: "ignore",
        });
        cleanups.push(() => child.kill("SIGKILL"));
        return { pid: child.pid!, ppid: process.pid, pgid: process.pid, started: "now" };
      };
      const marked = spawn({ ...process.env, [name]: value });
      const unmarked = spawn({ ...process.env, [name]: `${value}-other` });
      // `ps` and /proc show the environment only once the child has exec'd.
      await new Promise((resolve) => setTimeout(resolve, 300));
      // A process that has exited: `ps -p` then fails overall and still prints the others.
      const exited = NodeChildProcess.spawnSync(process.execPath, [
        "-e",
        "process.stdout.write(String(process.pid))",
      ]);
      const gone = { pid: Number(exited.stdout), ppid: 1, pgid: 1, started: "now" };
      expect(await claudeRowsWithMarker([unmarked, marked, gone], marker)).toEqual([marked]);
      expect(await claudeRowsWithMarker([], marker)).toEqual([]);
    },
  );
});

describe("claudeProcessGroupSpawnerFor", () => {
  it("leaves spawning to the SDK on Windows", () => {
    expect(claudeProcessGroupSpawnerFor("win32")).toBeUndefined();
    expect(typeof claudeProcessGroupSpawnerFor("darwin")).toBe("function");
  });
});

describe.skipIf(process.platform === "win32")("makeClaudeProcessGroupSpawner", () => {
  it("stops what the CLI left running once the CLI exits", async () => {
    const { cli, dir } = fakeClaudeCli(
      ['dir=$(dirname "$0")', 'sleep 600 > "$dir/alive" &', "cat > /dev/null"].join("\n"),
    );
    const alive = watchAlive(dir);
    const child = makeClaudeProcessGroupSpawner()({
      command: cli,
      args: [],
      cwd: dir,
      env: process.env,
      signal: new AbortController().signal,
    }) as unknown as NodeChildProcess.ChildProcess;
    cleanups.push(() => signalClaudeProcessGroup(child.pid, "SIGKILL"));
    await alive.started;

    child.stdin?.end();
    await alive.stopped;
  });

  it("stops a job the CLI started in its own process group once the CLI exits", async () => {
    const { cli, dir } = fakeClaudeCli(
      [
        'dir=$(dirname "$0")',
        `perl -e 'setpgrp(0, 0); exec @ARGV' sleep 600 > "$dir/alive" &`,
        'echo $! > "$dir/leftover.pid"',
        "cat > /dev/null",
      ].join("\n"),
    );
    cleanups.push(() => {
      try {
        process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
      } catch {}
    });
    const alive = watchAlive(dir);
    let refreshDescendants: (() => Promise<void>) | undefined;
    const child = makeClaudeProcessGroupSpawner({
      onSpawn: (handle) => (refreshDescendants = handle.refreshDescendants),
    })({
      command: cli,
      args: [],
      cwd: dir,
      env: process.env,
      signal: new AbortController().signal,
    }) as unknown as NodeChildProcess.ChildProcess;
    cleanups.push(() => signalClaudeProcessGroup(child.pid, "SIGKILL"));
    await alive.started;

    // The close path records the tree first, as the adapter does before closing the query.
    await refreshDescendants?.();
    child.stdin?.end();
    await alive.stopped;
  });

  // A Bash call's shell leads its own group and exits at once, so its `nohup … &` job is
  // re-parented, in the dead shell's group, before a poll records it.
  it("stops a job the CLI detached before a poll saw it once the CLI exits", async () => {
    const { cli, dir } = fakeClaudeCli(
      [
        'dir=$(dirname "$0")',
        // Not `sleep`: macOS hides the environment of Apple's own binaries, and with it the marker.
        `perl -e 'setpgrp(0, 0); exec @ARGV' sh -c '"$2" -e "$3" > "$1/alive" & echo $! > "$1/leftover.pid"' sh "$dir" '${process.execPath}' '${IDLE_SCRIPT}'`,
        "cat > /dev/null",
      ].join("\n"),
    );
    cleanups.push(() => {
      try {
        process.kill(Number(NodeFS.readFileSync(NodePath.join(dir, "leftover.pid"), "utf8")));
      } catch {}
    });
    const alive = watchAlive(dir);
    const child = makeClaudeProcessGroupSpawner()({
      command: cli,
      args: [],
      cwd: dir,
      env: process.env,
      signal: new AbortController().signal,
    }) as unknown as NodeChildProcess.ChildProcess;
    cleanups.push(() => signalClaudeProcessGroup(child.pid, "SIGKILL"));
    await alive.started;

    child.stdin?.end();
    await alive.stopped;
  });

  it("stops the CLI when the server that started it goes away", async () => {
    const { cli, dir } = fakeClaudeCli(
      ['dir=$(dirname "$0")', 'sleep 600 > "$dir/alive"'].join("\n"),
    );
    const alive = watchAlive(dir);
    const child = makeClaudeProcessGroupSpawner()({
      command: cli,
      args: [],
      cwd: dir,
      env: process.env,
      signal: new AbortController().signal,
    }) as unknown as NodeChildProcess.ChildProcess;
    cleanups.push(() => signalClaudeProcessGroup(child.pid, "SIGKILL"));
    await alive.started;

    // A dying server's descriptors close; the kernel would do this for it.
    for (const pipe of child.stdio) pipe?.destroy();
    await alive.stopped;
  });

  it("reports the stderr tail of an abnormal exit", async () => {
    const { cli, dir } = fakeClaudeCli('echo "boom sk-ant-leaked" >&2\nexit 3');
    const exit = new Promise<{ code: number | null; stderrTail: string }>((resolve) => {
      makeClaudeProcessGroupSpawner({ onAbnormalExit: resolve })({
        command: cli,
        args: [],
        cwd: dir,
        env: process.env,
        signal: new AbortController().signal,
      });
    });
    const result = await exit;
    expect(result.code).toBe(3);
    expect(result.stderrTail).toBe("boom sk-ant-[redacted]");
  });
});
