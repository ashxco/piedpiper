import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Same prefix as the old index, with deterministic ordering for messages sharing a timestamp.
  yield* sql`CREATE INDEX IF NOT EXISTS idx_projection_thread_messages_recency
    ON projection_thread_messages(thread_id, created_at, message_id)`;
  yield* sql`DROP INDEX IF EXISTS idx_projection_thread_messages_thread_created`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_projection_latest_thread_turn
    ON projection_turns(thread_id, requested_at DESC, turn_id DESC)
    WHERE turn_id IS NOT NULL`;
});
