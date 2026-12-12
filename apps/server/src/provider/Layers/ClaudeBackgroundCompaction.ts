import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  deleteSession,
  forkSession,
  query,
  type SDKMessage,
  type Options,
} from "@anthropic-ai/claude-agent-sdk";

const TITLE = "Pied Piper (background compaction)";
const TIMEOUT_MS = 20 * 60 * 1000;

interface CompactionSdk {
  forkSession: typeof forkSession;
  deleteSession: typeof deleteSession;
  query: (input: {
    prompt: string;
    options: Options;
  }) => AsyncIterable<SDKMessage> & { close(): void };
}

export interface CompactionSource {
  sessionId: string;
  head: string;
  threshold: number;
  cwd: string;
  options: Options;
  locate: () => Promise<string | undefined>;
}

export interface PreparedCompaction {
  sessionId: string;
  boundary: Extract<SDKMessage, { subtype: "compact_boundary" }>;
  unchanged: () => Promise<boolean>;
  discard: () => void;
}

export interface CompactionJob {
  settled: Promise<void>;
  cancel: () => void;
  take: () => PreparedCompaction | undefined;
}

async function version(path: string) {
  const file = await stat(path, { bigint: true });
  return [file.ino, file.size, file.mtimeNs].join("/");
}

// Claude's SDK changes every UUID on fork. Check provenance and the last completed
// step before spending tokens, and never delete a copy another client started using.
async function inspect(path: string, source: CompactionSource, copy: boolean) {
  const file = await open(path, "r");
  const digest = createHash("sha256");
  let head: unknown;
  let title: unknown;
  // Some CLI versions omit the queued text. Accept a single completed
  // enqueue/dequeue pair only if the transcript also records /compact.
  let enqueued = 0;
  let dequeued = 0;
  let compactCommand = false;
  let summary = false;
  try {
    for await (const line of file.readLines()) {
      digest.update(line).update("\n");
      if (!line.trim()) continue;
      const entry = JSON.parse(line);
      if (entry.isSidechain) continue;
      if (entry.type === "custom-title") title = entry.customTitle;
      if (copy && !entry.forkedFrom && entry.type === "queue-operation") {
        if (entry.operation === "enqueue") {
          if (entry.content !== undefined && entry.content !== "/compact") return;
          enqueued++;
          if (entry.content === "/compact") compactCommand = true;
        } else if (entry.operation === "dequeue") dequeued++;
        else return;
      }
      if (
        copy &&
        !entry.forkedFrom &&
        entry.type === "attachment" &&
        entry.attachment?.type === "queued_command"
      )
        return;
      if (entry.type !== "user" && entry.type !== "assistant") continue;
      if (copy && !entry.forkedFrom) {
        if (entry.type === "assistant") return;
        if (
          typeof entry.message?.content === "string" &&
          entry.message.content.startsWith("<command-name>/compact</command-name>")
        )
          compactCommand = true;
        if (entry.isCompactSummary) summary = true;
        else if (
          typeof entry.message?.content !== "string" ||
          !/^(<local-command-(caveat|stdout)>|<command-name>\/compact<\/command-name>)/.test(
            entry.message.content,
          )
        )
          return;
        continue;
      }
      if (copy && entry.forkedFrom.sessionId !== source.sessionId) return;
      head =
        entry.type === "assistant" && entry.message?.stop_reason === "end_turn"
          ? copy
            ? entry.forkedFrom.messageUuid
            : entry.uuid
          : undefined;
    }
    if (enqueued > 1 || enqueued !== dequeued || (enqueued && !compactCommand)) return;
    if (head !== source.head || (copy && title !== TITLE)) return;
    return { summary, digest: digest.digest("hex") };
  } finally {
    await file.close();
  }
}

async function prepare(
  source: CompactionSource,
  controller: AbortController,
  sdk: CompactionSdk,
): Promise<PreparedCompaction | undefined> {
  const { signal } = controller;
  const path = await source.locate();
  if (!path || signal.aborted) return;
  const original = await version(path);
  const sourceContent = await inspect(path, source, false);
  if (!sourceContent || signal.aborted) return;
  const dir = source.cwd;
  const { sessionId } = await sdk.forkSession(source.sessionId, {
    dir,
    upToMessageId: source.head,
    title: TITLE,
  });
  if (sessionId === source.sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  const copy = join(dirname(path), sessionId + ".jsonl");
  const removeUnused = async () => {
    const before = await version(copy);
    if ((await inspect(copy, source, true)) && (await version(copy)) === before) {
      await sdk.deleteSession(sessionId, { dir });
    }
  };
  const discard = () => {
    void removeUnused().catch(() => undefined);
  };
  let ready = false;
  try {
    if (signal.aborted || !(await inspect(copy, source, true)) || signal.aborted) return;
    const { model, pathToClaudeCodeExecutable, settingSources, env, systemPrompt, settings } =
      source.options;
    const runtime = sdk.query({
      prompt: "/compact",
      options: {
        cwd: dir,
        resume: sessionId,
        abortController: controller,
        ...(model ? { model } : {}),
        ...(pathToClaudeCodeExecutable ? { pathToClaudeCodeExecutable } : {}),
        ...(settingSources ? { settingSources } : {}),
        ...(env ? { env } : {}),
        ...(systemPrompt ? { systemPrompt } : {}),
        settings: { ...(typeof settings === "object" ? settings : {}), disableAllHooks: true },
        tools: [],
        permissionMode: "dontAsk",
        promptSuggestions: false,
        strictMcpConfig: true,
      },
    });
    let boundary: PreparedCompaction["boundary"] | undefined;
    let success = false;
    try {
      for await (const message of runtime) {
        if (signal.aborted || message.session_id !== sessionId) return;
        if (message.type === "system" && message.subtype === "compact_boundary") boundary = message;
        if (message.type === "result") {
          success = message.subtype === "success" && !message.is_error;
          break;
        }
      }
    } finally {
      runtime.close();
    }
    if (!success || !boundary || signal.aborted) return;
    const { pre_tokens: pre, post_tokens: post } = boundary.compact_metadata;
    if (!Number.isFinite(pre) || !post || !(post > 0 && post < pre && post < source.threshold))
      return;
    const prepared = await version(copy);
    const content = await inspect(copy, source, true);
    if (!content?.summary) return;
    // Claude touches the JSONL when initializing a resume. A changed timestamp
    // alone is harmless, but the transcript must still match in full.
    const matches = async (file: string, stamp: string, digest: string) => {
      const current = await version(file);
      if (current === stamp) return true;
      return (
        (await inspect(file, source, file === copy))?.digest === digest &&
        (await version(file)) === current
      );
    };
    const unchanged = async () =>
      (await matches(copy, prepared, content.digest)) &&
      (await matches(path, original, sourceContent.digest));
    if (!(await unchanged()) || signal.aborted) return;
    ready = true;
    return { sessionId, boundary, unchanged, discard };
  } finally {
    if (!ready) discard();
  }
}

// Ownership transfers synchronously. A send never waits for the summarizer.
export function beginClaudeCompaction(
  source: CompactionSource,
  sdk: CompactionSdk = { forkSession, deleteSession, query },
): CompactionJob {
  const controller = new AbortController();
  let result: PreparedCompaction | undefined;
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  timer.unref();
  const settled = prepare(source, controller, sdk)
    .then((copy) => {
      if (controller.signal.aborted) copy?.discard();
      else result = copy;
    })
    .catch(() => undefined)
    .finally(() => clearTimeout(timer));
  const cancel = () => {
    clearTimeout(timer);
    controller.abort();
    result?.discard();
    result = undefined;
  };
  return {
    settled,
    cancel,
    take() {
      const copy = result;
      result = undefined;
      cancel();
      return copy;
    },
  };
}
