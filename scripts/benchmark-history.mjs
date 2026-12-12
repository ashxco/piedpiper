// TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --import tsx scripts/benchmark-history.mjs
// All data lives in a private, in-memory SQLite database.
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { OrchestrationProjectionSnapshotQueryLive } from "../apps/server/src/orchestration/Layers/ProjectionSnapshotQuery.ts";
import { ProjectionSnapshotQuery } from "../apps/server/src/orchestration/Services/ProjectionSnapshotQuery.ts";
import { SqlitePersistenceMemory } from "../apps/server/src/persistence/Layers/Sqlite.ts";
import {
  createSidebarSearch,
  searchSidebarThreads,
} from "../apps/web/src/components/Sidebar.logic.ts";
import {
  createTimelineEntriesSelector,
  createTimelineRowsSelector,
} from "../apps/web/src/components/chat/incrementalTimeline.ts";
import { deriveMessagesTimelineRows } from "../apps/web/src/components/chat/MessagesTimeline.logic.ts";
import { deriveTimelineMinimapItems } from "../apps/web/src/components/chat/MessagesTimeline.minimap.logic.ts";
import { deriveTimelineEntries } from "../apps/web/src/session-logic.ts";

const layer = OrchestrationProjectionSnapshotQueryLive.pipe(
  Layer.provideMerge(SqlitePersistenceMemory),
);

function report(label, samples) {
  console.log(
    label,
    samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)].toFixed(3),
    "ms",
  );
}
function measure(label, work) {
  const result = work();
  const samples = [];
  for (let i = 0; i < 17; i++) {
    const start = performance.now();
    const next = work();
    samples.push(performance.now() - start);
    assert.deepEqual(next, result);
  }
  report(label, samples);
}

const full = await Effect.runPromise(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const query = yield* ProjectionSnapshotQuery;
    const time = "2026-01-01T00:00:00.000Z";
    yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES ('p','Project','/tmp/project','[]',${time},${time})`;
    yield* sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<500)
    INSERT INTO projection_threads (thread_id,project_id,title,model_selection_json,created_at,updated_at)
    SELECT 't'||i,'p','Thread '||i,'{"provider":"codex","model":"gpt-5-codex"}',${time},${time} FROM n`;
    yield* sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT INTO projection_thread_messages(message_id,thread_id,turn_id,role,text,is_streaming,created_at,updated_at)
    SELECT thread_id||'-'||i,thread_id,'turn'||((i+1)/2), CASE WHEN i%2 THEN 'user' ELSE 'assistant' END,
      ${"Review the tests for the file components/Project.tsx. ".repeat(3)}||thread_id||i,0,
      strftime('%Y-%m-%dT%H:%M:%fZ','2026-01-01','+'||i||' seconds'),${time}
    FROM n CROSS JOIN projection_threads`;
    let baseline;
    for (const activeThreadId of [undefined, "t1"]) {
      const times = [];
      let model;
      for (let i = -1; i < 7; i++) {
        const start = performance.now();
        model = yield* query.getSnapshot({ activeThreadId });
        if (i >= 0) times.push(performance.now() - start);
      }
      const label = activeThreadId ? "Compact snapshot" : "Full snapshot";
      report(label, times);
      console.log(label, Buffer.byteLength(JSON.stringify(model)), "JSON bytes");
      if (!baseline) baseline = model;
      else {
        assert.deepEqual(model.threads[0], baseline.threads[0]);
        assert.equal(model.threads.filter((t) => t.deferredMessages).length, 499);
        const page = yield* query.getThreadMessages(["t2"]);
        assert.deepEqual(
          page.histories[0].messages,
          baseline.threads.find((t) => t.id === "t2").messages,
        );
      }
    }
    return baseline;
  }).pipe(Effect.provide(layer)),
);

const threads = full.threads;
const search = createSidebarSearch("unmatched");
for (const cached of [false, true]) {
  let token = 0;
  measure(cached ? "Cached search" : "Full search", () => {
    const messages = new Map(threads.map((t) => [t.id, t.messages]));
    const list = threads[0].messages;
    messages.set(
      threads[0].id,
      list.with(-1, { ...list.at(-1), streaming: true, text: String(token++) }),
    );
    const get = (id) => messages.get(id);
    return cached ? search(threads, get) : searchSidebarThreads(threads, "unmatched", get);
  });
}

const initial = threads.slice(0, 20).flatMap((thread, index) =>
  thread.messages.map((message, i) => ({
    ...message,
    turnId: thread.id + message.turnId,
    createdAt: new Date(1700000000000 + index * 100000 + i * 1000).toISOString(),
  })),
);
const plans = [],
  work = [];
const activeTurnId = initial.at(-1).turnId;
const input = {
  activeTurnId,
  latestTurn: {
    turnId: activeTurnId,
    state: "running",
    completedAt: null,
    startedAt: initial.at(-1).createdAt,
  },
  activeTurnInProgress: true,
  completionDividerBeforeEntryId: null,
};
for (const cached of [false, true]) {
  const entries = cached ? createTimelineEntriesSelector() : deriveTimelineEntries;
  const rows = cached
    ? createTimelineRowsSelector()
    : (args) => {
        const result = deriveMessagesTimelineRows(args);
        return { rows: result, minimapItems: deriveTimelineMinimapItems(result) };
      };
  measure(cached ? "Incremental timeline x32" : "Full timeline x32", () => {
    let result;
    for (let i = 0; i < 32; i++) {
      const messages = initial.with(-1, {
        ...initial.at(-1),
        streaming: true,
        text: "word ".repeat(i + 1),
      });
      result = rows({ ...input, timelineEntries: entries(messages, plans, work) });
    }
    return [result.rows.length, result.minimapItems.at(-1)];
  });
}
