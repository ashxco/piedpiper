# Observability

The server writes three kinds of output:

- **Logs** go to stdout and are not saved. A log written inside a span is saved as an event on that
  span.
- **Traces**: every finished span is appended to a local NDJSON file.
- **Metrics** live in the process. They leave it only when an OTLP endpoint is set.

The setup is in `apps/server/src/observability/Layers/Observability.ts`.

## The trace file

By default the trace file is `~/.piedpiper/userdata/logs/server.trace.ndjson`. Change the path with
`PIEDPIPER_TRACE_FILE`. Each line is one span:

| Field                               | Meaning                                       |
| ----------------------------------- | --------------------------------------------- |
| `name`                              | Span name                                     |
| `traceId`, `spanId`, `parentSpanId` | Correlation                                   |
| `durationMs`                        | Elapsed time                                  |
| `attributes`                        | Structured context (strings cut at 500 chars) |
| `events`                            | Logs and events recorded inside the span      |
| `exit`                              | `Success`, `Failure` or `Interrupted`         |

The schema is in `apps/server/src/observability/TraceRecord.ts`.

- **Batching:** records are written in batches, so a crash can lose up to one batch window of them.
- **Browser spans:** the web app posts its RPC client spans to `POST /api/observability/v1/traces`,
  and the server writes them to the same file. Select them with
  `.resourceAttributes["service.name"] == "piedpiper-web"`.

To get a summary without a running server, build the server and run:

```bash
node apps/server/dist/bin.mjs trace summary --since 30m --limit 40
```

It reads the file and its rotated backups and prints counts, rates, latency percentiles and exits
per span name. A few `jq` queries for common checks:

```bash
# Failed spans
jq -c 'select(.exit._tag != "Success") | {name, durationMs, exit}' server.trace.ndjson

# The slowest spans
jq -s 'sort_by(-.durationMs) | .[:20] | map({name, durationMs})' server.trace.ndjson

# Event loop stalls
jq -c 'select(.name == "server.eventLoop.stall") | .attributes' server.trace.ndjson
```

## Exporting to Grafana

Run a local Grafana LGTM stack:

```bash
docker run --name lgtm -p 3000:3000 -p 4317:4317 -p 4318:4318 --rm -ti grafana/otel-lgtm
```

Then start Pied Piper from a shell with:

```bash
export PIEDPIPER_OTLP_TRACES_URL=http://localhost:4318/v1/traces
export PIEDPIPER_OTLP_METRICS_URL=http://localhost:4318/v1/metrics
export PIEDPIPER_OTLP_SERVICE_NAME=piedpiper-local
```

Open `http://localhost:3000` and log in as `admin` / `admin`. Fully restart the app after you
change these variables.

You can also set the endpoints in **Settings > Diagnostics**, which take effect after a restart.
For each signal the first of these that applies wins (`resolveOtlpSignal` in
`packages/shared/src/otelEnvironment.ts`):

1. `OTEL_SDK_DISABLED`, which turns everything off.
2. `PIEDPIPER_OTLP_*_URL`.
3. The standard `OTEL_*` variables. An exporter set to `none` turns that signal off.
4. The value the desktop app passes in.
5. The saved setting.

## Environment variables

| Variable                            | Default            | Purpose                            |
| ----------------------------------- | ------------------ | ---------------------------------- |
| `PIEDPIPER_TRACE_FILE`              | see above          | Trace file path                    |
| `PIEDPIPER_TRACE_MAX_BYTES`         | `10485760`         | Size at which the file rotates     |
| `PIEDPIPER_TRACE_MAX_FILES`         | `10`               | Rotated files kept                 |
| `PIEDPIPER_TRACE_BATCH_WINDOW_MS`   | `1000`             | Flush window (also flushes at 256) |
| `PIEDPIPER_TRACE_MIN_LEVEL`         | `Info`             | Lowest span level recorded         |
| `PIEDPIPER_TRACE_TIMING_ENABLED`    | `true`             | Timing metadata on spans           |
| `PIEDPIPER_OTLP_TRACES_URL`         | unset              | OTLP trace endpoint                |
| `PIEDPIPER_OTLP_METRICS_URL`        | unset              | OTLP metrics endpoint              |
| `PIEDPIPER_OTLP_LOGS_URL`           | unset              | OTLP logs endpoint                 |
| `PIEDPIPER_OTLP_EXPORT_INTERVAL_MS` | `10000`            | Metrics export interval            |
| `PIEDPIPER_OTLP_SERVICE_NAME`       | `piedpiper-server` | `service.name` on exported data    |
| `PIEDPIPER_LOG_LEVEL`               | `Info`             | Lowest level printed to stdout     |

## Metrics

They're defined in `apps/server/src/observability/Metrics.ts`:

- RPC: `piedpiper_rpc_requests_total`, `piedpiper_rpc_request_duration`
- Orchestration:
  - `piedpiper_orchestration_commands_total` and `piedpiper_orchestration_command_duration`
  - `piedpiper_orchestration_command_ack_duration`: the time from dispatching a command to its first
    committed event
  - `piedpiper_orchestration_events_processed_total`
- Providers: `piedpiper_provider_sessions_total`, `piedpiper_provider_turns_total`,
  `piedpiper_provider_turn_duration`, `piedpiper_provider_runtime_events_total`
- Git: `piedpiper_git_commands_total`, `piedpiper_git_command_duration`
- Terminal: `piedpiper_terminal_sessions_total`, `piedpiper_terminal_restarts_total`

## Adding instrumentation

- **What to trace:** put spans on boundaries such as RPC handlers, provider calls, process runs
  and queries, not on small helpers. `Effect.fn("name")` gives a function its span.
- **Where detail goes:** IDs, paths and other values with many possible values belong in span
  attributes. Keep metric labels to a few fixed values, so the number of series stays bounded.
- **Logs:** write logs with `Effect.log*` inside a span so they are saved with it.

## Analytics and other network calls

- **PostHog:** product analytics are off unless `PIEDPIPER_POSTHOG_KEY` is set, and with no key
  nothing is sent.
  - With a key set, `PIEDPIPER_TELEMETRY_ENABLED=false` turns them off.
  - `bun scripts/dev-runner.ts` sets `PIEDPIPER_TELEMETRY_ENABLED=false` unless you've already set
    it.
  - Events carry a hashed identifier instead of an account id.
- **File icons:** the web app loads file and folder icons from the vscode-icons set on
  `https://cdn.jsdelivr.net`, pinned in `apps/web/src/vscode-icons.ts`, so jsDelivr sees your IP
  address and which icon names are requested.
