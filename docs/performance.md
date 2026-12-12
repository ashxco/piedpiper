# Local performance measurements

Measured on December 11, 2026, on Apple Silicon with Node.js 24.24.0. The baseline includes the previous upstream integration through `b067483`. Times are milliseconds for the entire workload in each row. These measurements cover in-process work. They exclude provider response time, network and database I/O, browser layout and paint, and application startup.

| Workload                                                           | Before (ms) | After (ms) | Speedup |
| ------------------------------------------------------------------ | ----------: | ---------: | ------: |
| Server projection, 256 text deltas with 5,000 threads              |     65.6517 |     0.1538 |  426.9× |
| Server projection, 256 activities with one thread                  |      4.6454 |     0.2796 |   16.6× |
| Server projection, 256 text deltas with one thread                 |      8.4233 |     0.1621 |   52.0× |
| Web activity retention, 256 appends                                |      4.5079 |     0.2151 |   21.0× |
| Web replay, 256 alternating text and activity events               |      4.5543 |     0.2530 |   18.0× |
| Project index, 5,000 threads in one project                        |      9.0299 |     0.0368 |  245.4× |
| Web reconnect, 5,000 empty thread histories                        |     11.6141 |     0.7892 |   14.7× |
| Web reducer alone, 256 separate text updates                       |      0.9267 |     0.7469 |    1.2× |
| Web reducer with the notification check, 256 separate text updates |     11.2237 |     0.8250 |   13.6× |
| Tool previews, 512 chunks across 16 items                          |      0.1703 |     0.0121 |   14.1× |
| Sidebar summaries, 100 histories of 500 activities                 |      1.0834 |     0.0701 |   15.5× |
| File picker, first 30 entries from a warm index                    |      0.5449 |     0.0054 |  100.9× |
| File picker, eight successive prefixes of `composer`               |     21.1068 |     1.2544 |   16.8× |

## Method

Run `node --import tsx scripts/benchmark-performance.mjs` from the repository root with dependencies installed. The script uses deterministic synthetic data and performs a warmup followed by nine timed samples of at least 50 ms each. It checks for consistent result counts. The table uses the median of three process medians per version. The order of the two versions alternated between pairs.

The server workload starts with events at the output of the event store. Both versions keep schema validation in the store. The baseline calls the previous projector and the optimized code calls the projector for validated events. The large thread test repeatedly updates one active thread, so it benefits most from keeping a small set of changes. Runs that cycle through many threads will incur more map copies.

The web replay starts with 1,000 threads and 2,000 messages in the active thread. The notification workload includes the same state transition check used by the notification coordinator. The reducer-only workload omits subscribers. The file picker uses a cached index of 24,000 synthetic file paths and a limit of 30. Initial directory scanning and indexing are outside the timing window.

As a separate correctness check, comparisons with the original code matched for 955 query and limit combinations and for 6,000 events in 250 batches. Unit tests also cover replay, pinned activities, snapshot isolation, deletion, fallback timestamps, late tool output, and plan selection.

## Conversation history and streaming

Run `TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --import tsx scripts/benchmark-history.mjs` from the repository root. The script creates a private in-memory SQLite database with 500 threads of 100 text messages each. It compares the full and compact paths in the same build. The table shows medians of three process medians, with seven timed samples per snapshot and 17 per web workload. Other local test processes were active during measurement.

| Workload                                                                    |             Full |     Optimized |  Ratio |
| --------------------------------------------------------------------------- | ---------------: | ------------: | -----: |
| SQLite snapshot query and decoding                                          |       495.407 ms |     61.255 ms |   8.1× |
| Snapshot JSON size                                                          | 16,442,504 bytes | 301,094 bytes |  54.6× |
| Unchanged search with one streaming update, no matches                      |        15.152 ms |      0.111 ms | 136.5× |
| Timeline entries, rows and minimap for 32 updates to a 2,000-message thread |        30.270 ms |      2.586 ms |  11.7× |

The compact snapshot contains the selected conversation. The client loads other message histories when opened or searched, up to 16 threads per request. The search timing starts with histories loaded and the query warm. It excludes the first search and the time spent requesting missing histories. The fixture has no activity payloads, attachments, plans or checkpoint files. Results exclude WebSocket transport, browser layout and paint, provider latency and server process startup.

The latest-turn query also runs on full engine startup. It returns one row per thread with a turn and calculates the global timestamps separately. The snapshot fixture above has no turn rows, so its ratio measures the message-loading change alone. For PR searches the server limits concurrent lookups to four and reads local refs without calculating a working-tree diff. Tests cover reuse of recent status, invalidation and lookup with a locked index.
