import { appendFile, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, it, vi } from "vitest";
import { beginClaudeCompaction } from "./ClaudeBackgroundCompaction.ts";

const sourceId = "eb49dc13-56ac-42c3-bd14-c48f40af5ca7";
const copyId = "cb8a115f-a89c-4fd1-864f-88f49a6b4a38";
const line = (entry: unknown) => JSON.stringify(entry) + "\n";

it.each(["ready", "cancelled", "advanced", "claimed", "larger", "missing summary", "error"])(
  "only transfers an unchanged, smaller fork and protects other writers (%s)",
  async (scenario) => {
    const cwd = await mkdtemp(join(tmpdir(), "pied-compaction-"));
    const path = join(cwd, sourceId + ".jsonl");
    const copy = join(cwd, copyId + ".jsonl");
    const last = { uuid: "head", type: "assistant", message: { stop_reason: "end_turn" } };
    await writeFile(path, line(last));
    const remove = vi.fn(async () => {});
    const close = vi.fn();
    try {
      const job = beginClaudeCompaction(
        {
          cwd,
          sessionId: sourceId,
          head: "head",
          threshold: 167000,
          options: {},
          locate: async () => path,
        },
        {
          forkSession: async (sessionId, options) => {
            await writeFile(
              copy,
              line({
                ...last,
                uuid: "new",
                forkedFrom: { sessionId, messageUuid: options?.upToMessageId },
              }) + line({ type: "custom-title", customTitle: options?.title }),
            );
            return { sessionId: copyId };
          },
          deleteSession: remove,
          query({ prompt, options }) {
            return {
              close,
              async *[Symbol.asyncIterator]() {
                if (scenario === "cancelled") {
                  job.cancel();
                  return;
                }
                if (scenario === "error") throw new Error("failed");
                if (
                  prompt !== "/compact" ||
                  options.resume !== copyId ||
                  options.permissionMode !== "dontAsk"
                )
                  return;
                await appendFile(
                  copy,
                  line({ type: "queue-operation", operation: "enqueue" }) +
                    line({ type: "queue-operation", operation: "dequeue" }) +
                    line({
                      type: "user",
                      message: { content: "<command-name>/compact</command-name>" },
                    }),
                );
                if (scenario !== "missing summary")
                  await appendFile(copy, line({ type: "user", isCompactSummary: true }));
                if (scenario === "advanced") await appendFile(path, line({ type: "user" }));
                if (scenario === "claimed")
                  await appendFile(copy, line({ type: "user", message: { content: "new work" } }));
                yield {
                  type: "system",
                  subtype: "compact_boundary",
                  session_id: copyId,
                  compact_metadata: {
                    trigger: "manual",
                    pre_tokens: 150000,
                    post_tokens: scenario === "larger" ? 151000 : 5000,
                  },
                } as SDKMessage;
                yield {
                  type: "result",
                  subtype: "success",
                  session_id: copyId,
                  is_error: false,
                } as SDKMessage;
              },
            };
          },
        },
      );
      await job.settled;
      const result = job.take();
      expect(close).toHaveBeenCalledOnce();
      if (scenario === "ready") {
        expect(result?.sessionId).toBe(copyId);
        await utimes(copy, 123456, 123456);
        expect(await result?.unchanged()).toBe(true);
        await appendFile(path, line({ type: "user" }));
        expect(await result?.unchanged()).toBe(false);
        expect(job.take()).toBeUndefined();
        expect(remove).not.toHaveBeenCalled();
      } else {
        expect(result).toBeUndefined();
        if (scenario === "claimed") expect(remove).not.toHaveBeenCalled();
        else await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(copyId, { dir: cwd }));
      }
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
