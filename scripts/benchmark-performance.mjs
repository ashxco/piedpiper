// Run with node --import tsx scripts/benchmark-performance.mjs. Synthetic inputs, no user data or network.
import { diffThreadNotifications } from "../apps/web/src/threadNotifications.ts";
import { Effect, Layer, Path } from "effect";
import { projectPersistedEvent } from "../apps/server/src/orchestration/projector.ts";
import { GitCore } from "../apps/server/src/git/Services/GitCore.ts";
import { WorkspaceEntriesLive } from "../apps/server/src/workspace/Layers/WorkspaceEntries.ts";
import { WorkspaceEntries } from "../apps/server/src/workspace/Services/WorkspaceEntries.ts";
import { WorkspacePaths } from "../apps/server/src/workspace/Services/WorkspacePaths.ts";
import {
  selectSidebarRows,
  applyOrchestrationEvent,
  applyToolInputPreviewBatch,
  applyOrchestrationEvents,
  syncServerReadModel,
  useStore,
} from "../apps/web/src/store.ts";
import { buildSidebarThreadSummary } from "../apps/web/src/lib/storeDataMapping.ts";
import {
  appendThreadActivity,
  buildThreadIdsByProjectId,
} from "../apps/web/src/lib/storeUpdateHelpers.ts";

const list = (count, build) => Array.from({ length: count }, (_, i) => build(i));
const date = (i) => new Date(1700000000000 + i * 40).toISOString();
const activity = (i) => ({
  id: "a" + i,
  sequence: i,
  createdAt: date(i),
  kind: i % 5 === 0 ? "reasoning.block" : "tool.completed",
  tone: "tool",
  summary: "Read file",
  payload: { providerItemId: "item" + i },
  turnId: "turn",
});
const message = (i) => ({
  id: "m" + i,
  createdAt: date(i),
  updatedAt: date(i),
  role: i % 2 ? "assistant" : "user",
  turnId: "turn",
  text: "hello",
  streaming: i === 1999,
});
const thread = (i) => ({
  id: "thread-" + i,
  projectId: "project",
  title: "Thread " + i,
  modelSelection: { provider: "claudeAgent", model: "claude-opus-5-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdAt: date(i),
  updatedAt: date(i),
  archivedAt: null,
  deletedAt: null,
  branch: null,
  worktreePath: null,
  session: null,
  latestTurn: null,
  proposedPlans: [],
  activities: [],
  messages: [],
  checkpoints: [],
});
const threads = list(5000, thread);
const active = {
  ...threads.at(-1),
  activities: list(625, activity),
  messages: list(2000, message),
};
const server = {
  threads: new Map([[active.id, active]]),
  projects: new Map(),
  snapshotSequence: 0,
  updatedAt: date(0),
};
const web = syncServerReadModel(useStore.getState(), {
  projects: [],
  threads: [...threads.slice(-1000, -1), active],
});
const events = list(256, (i) => ({
  type: "thread.activity-appended",
  eventId: "event-" + i,
  aggregateKind: "thread",
  aggregateId: active.id,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
  sequence: 2000 + i,
  occurredAt: date(2000 + i),
  payload: { threadId: active.id, activity: activity(2000 + i) },
}));
const deltas = events.map((event) => ({
  ...event,
  type: "thread.message-sent",
  payload: {
    threadId: active.id,
    messageId: "m1999",
    role: "assistant",
    text: " token",
    turnId: "turn",
    streaming: true,
    createdAt: date(1999),
    updatedAt: event.occurredAt,
  },
}));
const mixed = events.map((event, i) => (i % 2 ? event : deltas[i]));
const replay = (batch, initial = server) =>
  Effect.runSync(
    Effect.gen(function* () {
      let model = initial;
      for (const event of batch) model = yield* projectPersistedEvent(model, event);
      return model.threads.get(active.id);
    }),
  );
// Median of nine timed samples. The first run warms the path and supplies the result check.
function measure(name, work) {
  const check = work();
  const samples = [];
  for (let trial = 0; trial < 9; trial++) {
    let count = 0,
      elapsed;
    const start = performance.now();
    do {
      if (work() !== check) throw new Error("Inconsistent result for " + name);
      count++;
      elapsed = performance.now() - start;
    } while (elapsed < 50);
    samples.push(elapsed / count);
  }
  console.log(name, samples.toSorted((a, b) => a - b)[4].toFixed(4), "ms", check);
}
const busyServer = {
  ...server,
  threads: new Map(threads.map((t) => [t.id, t.id === active.id ? active : t])),
};
measure(
  "Server / 256 deltas with 5000 threads",
  () => replay(deltas, busyServer).messages.at(-1).text.length,
);
measure("Server / 256 activities", () => replay(events).activities.length);
measure("Server / 256 text deltas", () => replay(deltas).messages.at(-1).text.length);
measure(
  "Web / 256 activities",
  () =>
    events.reduce((rows, e) => appendThreadActivity(rows, e.payload.activity), active.activities)
      .length,
);
measure(
  "Web / mixed replay",
  () => applyOrchestrationEvents(web, mixed).threads.at(-1).messages.at(-1).text.length,
);
measure("Web / project index", () => buildThreadIdsByProjectId(threads).project.length);
measure(
  "Web / reconnect",
  () => syncServerReadModel(web, { projects: [], threads }).threads.length,
);
measure("Web / 256 individual text updates", () => {
  let state = web;
  for (const event of deltas) state = applyOrchestrationEvent(state, event);
  return state.threads.at(-1).messages.at(-1).text.length;
});
measure("Web / 256 text updates with notification subscriber", () => {
  let state = web;
  let previous = diffThreadNotifications(null, Object.values(state.sidebarThreadsById)).next;
  let notifications = 0;
  for (const event of deltas) {
    const next = applyOrchestrationEvent(state, event);
    if (selectSidebarRows(next) !== selectSidebarRows(state)) {
      const changes = diffThreadNotifications(previous, Object.values(next.sidebarThreadsById));
      previous = changes.next;
      notifications += changes.events.length;
    }
    state = next;
  }
  return state.threads.at(-1).messages.at(-1).text.length + notifications;
});

const previews = list(512, (i) => ({
  threadId: active.id,
  itemId: "preview-" + (i % 16),
  toolName: "Write",
  fieldName: "content",
  delta: "text",
}));
measure(
  "Web / 512 preview deltas",
  () =>
    applyToolInputPreviewBatch(web, previews).toolInputPreviews[active.id]["preview-1"].text.length,
);

const rows = list(100, (i) => ({
  ...active,
  id: "row-" + i,
  session: { provider: "claudeAgent" },
  messages: [],
  activities: list(500, (j) => activity(i * 500 + j)),
}));
measure("Web / 100 sidebar summaries", () =>
  rows.reduce((sum, row) => sum + Number(buildSidebarThreadSummary(row).hasPendingApprovals), 0),
);

// Exercise the actual service on a warm workspace index with a deterministic Git listing.
const paths = list(
  24000,
  (i) => "packages/p" + (i % 100) + "/src/" + (i % 41 === 0 ? "Composer" : "Widget") + i + ".tsx",
);
const layer = WorkspaceEntriesLive.pipe(
  Layer.provide([
    Path.layer,
    Layer.succeed(WorkspacePaths, { normalizeWorkspaceRoot: Effect.succeed }),
    Layer.succeed(GitCore, {
      isInsideWorkTree: () => Effect.succeed(true),
      listWorkspaceFiles: () => Effect.succeed({ paths, truncated: false }),
      filterIgnoredPaths: (_, files) => Effect.succeed(files),
    }),
  ]),
);
await Effect.runPromise(
  Effect.gen(function* () {
    const workspace = yield* WorkspaceEntries;
    const search = (query) =>
      Effect.runSync(workspace.search({ cwd: "/workspace", query, limit: 30 }));
    search("");
    measure("Workspace / open picker", () => search("").entries.length);
    measure("Workspace / type composer", () =>
      ["c", "co", "com", "comp", "compo", "compos", "compose", "composer"].reduce(
        (total, query) => total + search(query).entries.length,
        0,
      ),
    );
  }).pipe(Effect.provide(layer)),
);
