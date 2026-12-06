import { ThreadId } from "@piedpiper/contracts";
import { describe, expect, it } from "vitest";

import {
  advanceAssistantTextScan,
  assistantTextReadyBoundary,
  EMPTY_ASSISTANT_TEXT_SCAN,
  openTaskIdsInActivities,
  splitBufferedAssistantText,
  settleOpenTasksCommands,
} from "./ProviderRuntimeIngestionHelpers.ts";

const task = (kind: "task.started" | "task.completed", taskId: string, createdAt: string) => ({
  kind,
  createdAt,
  payload: { taskId },
});

describe("openTaskIdsInActivities", () => {
  it("closes a task whose completion sorts first within one timestamp", () => {
    expect(
      openTaskIdsInActivities([
        task("task.completed", "a", "2026-01-01T00:00:00.000Z"),
        task("task.started", "a", "2026-01-01T00:00:00.000Z"),
      ]),
    ).toEqual([]);
  });

  it("keeps a restarted task id open", () => {
    expect(
      openTaskIdsInActivities([
        task("task.started", "a", "2026-01-01T00:00:00.000Z"),
        task("task.completed", "a", "2026-01-01T00:00:01.000Z"),
        task("task.started", "a", "2026-01-01T00:00:02.000Z"),
      ]),
    ).toEqual(["a"]);
  });
});

describe("settleOpenTasksCommands", () => {
  it("closes each open task with no turn, so a later revert keeps the completion", () => {
    let nextCommand = 0;
    const [command, ...rest] = settleOpenTasksCommands({
      threadId: ThreadId.makeUnsafe("thread-1"),
      activities: [task("task.started", "a", "2026-01-01T00:00:00.000Z")],
      createdAt: "2026-01-01T00:00:05.000Z",
      commandId: () => {
        nextCommand += 1;
        return `cmd-${nextCommand}` as never;
      },
    });
    expect(rest).toEqual([]);
    expect(command).toMatchObject({
      type: "thread.activity.append",
      commandId: "cmd-1",
      activity: {
        kind: "task.completed",
        summary: "Task stopped",
        payload: { taskId: "a", status: "stopped" },
        turnId: null,
      },
    });
  });
});

describe("advanceAssistantTextScan", () => {
  const text = [
    "Intro paragraph.",
    "",
    "## Section",
    "Body line.",
    "- first item",
    "- second item",
    "```ts",
    "const a = 1;",
    "",
    "```",
    "1. ordered",
    "2. next",
    "**Bold title**",
    "",
    "trailing partial",
  ].join("\n");

  it("resumes a growing buffer with the same boundary as a full scan", () => {
    for (const step of [1, 3, 7, 16]) {
      let scan = EMPTY_ASSISTANT_TEXT_SCAN;
      for (let end = 0; end <= text.length; end += step) {
        const prefix = text.slice(0, end);
        scan = advanceAssistantTextScan(scan, prefix);
        const boundary = assistantTextReadyBoundary(scan);
        expect(boundary === -1 ? "" : prefix.slice(0, boundary)).toBe(
          splitBufferedAssistantText(prefix).ready,
        );
      }
    }
  });

  it("keeps an unfinished fenced block inside a list item buffered", () => {
    expect(splitBufferedAssistantText("```a``` is inline.\n\n```\ncode\n\nmore\n")).toEqual({
      ready: "```a``` is inline.\n\n",
      rest: "```\ncode\n\nmore\n",
    });
    expect(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  y()")).toEqual({
      ready: "Intro\n\n",
      rest: "- ```ts\n  x()\n\n  y()",
    });
    expect(splitBufferedAssistantText("Intro\n\n- ```ts\n  x()\n\n  ```\nrest")).toEqual({
      ready: "Intro\n\n- ```ts\n  x()\n\n  ```\n",
      rest: "rest",
    });
    expect(splitBufferedAssistantText("Intro\n\n1. ~~~ts\n   x()\n\n   y()")).toEqual({
      ready: "Intro\n\n",
      rest: "1. ~~~ts\n   x()\n\n   y()",
    });
    expect(splitBufferedAssistantText("Intro\n\n-\t```ts\n    x()\n\n\t```\nrest")).toEqual({
      ready: "Intro\n\n-\t```ts\n    x()\n\n\t```\n",
      rest: "rest",
    });
    expect(splitBufferedAssistantText("- ```\n  x\n```\n\nbody\n```\nafter")).toEqual({
      ready: "- ```\n  x\n```\n\nbody\n```\n",
      rest: "after",
    });
    expect(splitBufferedAssistantText("Intro\n\n    - ```\n    output\n\nAfter\n\n")).toEqual({
      ready: "Intro\n\n    - ```\n    output\n\nAfter\n\n",
      rest: "",
    });
  });

  it("flushes paragraphs separated by carriage-return line endings", () => {
    expect(splitBufferedAssistantText("Intro\r\rBody")).toEqual({
      ready: "Intro\r\r",
      rest: "Body",
    });
    expect(splitBufferedAssistantText("Intro\r\rBody\r\rNext").ready).toBe("Intro\r\rBody\r\r");
    expect(splitBufferedAssistantText("Intro\r\n\r\nBody").ready).toBe("Intro\r\n\r\n");
  });

  it("handles a CRLF split across snapshots", () => {
    const ready = (scan: typeof EMPTY_ASSISTANT_TEXT_SCAN) => {
      const boundary = assistantTextReadyBoundary(scan);
      return boundary === -1 ? "" : scan.text.slice(0, boundary);
    };
    let scan = advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, "Intro\r");
    expect(ready(scan)).toBe("");
    scan = advanceAssistantTextScan(scan, "Intro\r\nBody");
    expect(ready(scan)).toBe("");
    scan = advanceAssistantTextScan(scan, "Intro\r\nBody\r\n\r");
    expect(ready(scan)).toBe("Intro\r\nBody\r\n\r");
    scan = advanceAssistantTextScan(scan, "Intro\r\nBody\r\n\r\nNext");
    expect(ready(scan)).toBe("Intro\r\nBody\r\n\r\n");

    const crlf = text.replaceAll("\n", "\r\n");
    for (const step of [1, 3, 7]) {
      let resumed = EMPTY_ASSISTANT_TEXT_SCAN;
      for (let end = 0; end <= crlf.length; end += step) {
        resumed = advanceAssistantTextScan(resumed, crlf.slice(0, end));
      }
      resumed = advanceAssistantTextScan(resumed, crlf);
      expect(ready(resumed)).toBe(splitBufferedAssistantText(crlf).ready);
    }
  });

  it("starts over when the text no longer extends the scanned text", () => {
    const scan = advanceAssistantTextScan(EMPTY_ASSISTANT_TEXT_SCAN, "```\ncode\n");
    const fresh = advanceAssistantTextScan(scan, "Para.\n\nNext");
    expect(assistantTextReadyBoundary(fresh)).toBe("Para.\n\n".length);
  });
});
