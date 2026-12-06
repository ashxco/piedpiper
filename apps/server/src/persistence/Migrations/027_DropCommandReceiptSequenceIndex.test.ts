import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";

const layer = it.layer(Layer.mergeAll(NodeSqliteClient.layerMemory()));

layer("027_DropCommandReceiptSequenceIndex", (it) => {
  it.effect("drops the unused result_sequence index and keeps the receipts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const receiptIndexes = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_command_receipts'
          AND name LIKE 'idx_orch_command_receipts_%'
        ORDER BY name
      `;

      yield* runMigrations({ toMigrationInclusive: 26 });
      assert.deepStrictEqual(
        (yield* receiptIndexes).map((row) => row.name),
        ["idx_orch_command_receipts_aggregate", "idx_orch_command_receipts_sequence"],
      );

      yield* sql`
        INSERT INTO orchestration_command_receipts (
          command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error
        ) VALUES (
          'command-1', 'thread', 'thread-1', '2026-01-01T00:00:00.000Z', 7, 'accepted', NULL
        )
      `;

      yield* runMigrations({ toMigrationInclusive: 27 });

      // The aggregate index is still read; only the sequence one goes.
      assert.deepStrictEqual(
        (yield* receiptIndexes).map((row) => row.name),
        ["idx_orch_command_receipts_aggregate"],
      );
      const rows = yield* sql<{ readonly resultSequence: number }>`
        SELECT result_sequence AS "resultSequence" FROM orchestration_command_receipts
      `;
      assert.deepStrictEqual(
        rows.map((row) => row.resultSequence),
        [7],
      );
    }),
  );
});
