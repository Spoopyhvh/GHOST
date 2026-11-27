# Native CLI and project-save performance

## What the profiling measured

A release build with phase timers in a temporary copy separated header parsing, decoding, snapshot construction and JSON serialization. At 32,768 decoded ARM64 instructions, median stage times over five runs were 0.007 ms for headers, 214.871 ms for decoding, 147.582 ms for constructing the snapshot and 267.285 ms for Foundation JSON serialization with sorted keys. On the 35-instruction Mach-O fixture, sorted JSON serialization took 5.052 ms median over 20 runs. Unsorted Foundation serialization reduced those medians to 102.865 ms and 0.382 ms. The production format retains deterministic key order.

Twenty separate program launches put the Node process floor at 46.936 ms median, and repeat save took 68.168 ms. An already-running baseline process spent 1.733 ms median in the cached save function over 100 calls. Cached saves issued an UPDATE, and a second SQLite connection holding a write transaction could block them.

## Changes and results

The native writer orders fixed ASCII field names bytewise, preserves JSON types and escapes, and transfers its owned output buffer through the existing C ABI. The Foundation writer remains a fallback for unfamiliar Foundation values. Scoped autorelease pools release temporary text encodings while a large array is serialized. The store checks the cache with a read and writes only if an explicit approval needs to change the grant.

| Workload | Baseline median | Updated median | Runs per build |
|---|---:|---:|---:|
| Cold native CLI, 35-instruction Mach-O | 13.734 ms | 9.809 ms | 20 |
| Raw ARM64, 8,192 instructions | 179.363 ms | 145.166 ms | 5 |
| Raw ARM64, 32,768 instructions | 672.855 ms | 549.254 ms | 5 |
| Repeat save, 8,192 instructions | 63.188 ms | 63.372 ms | 12 |
| First save, 8,192 instructions | 277.158 ms | 237.281 ms | 1 |

Timings are from the same Apple Silicon host, interleaved by build. Each CLI measurement includes launch and collection of stdout. First-save values are individual observations. The repeat-save change removed unnecessary write contention, with comparable end-to-end latency in this sample. Peak child RSS for one capped raw run was 76,922,880 bytes before and 69,844,992 after per Darwin getrusage. This does not measure memory across the whole SwiftUI app.

All timed reports were byte-identical with baseline and across repeated invocations. A direct serialization test covered Unicode, control-character escapes, booleans, JSON null, integer extrema and Foundation fallback. The cache test fails against the baseline with a concurrent write transaction and passes with unchanged project identity and revision. Tests also confirm that an explicit grant can upgrade a private snapshot while a private save preserves a revocation. Release and sanitizer checks covered known-safe artifacts.

Run the paired benchmark against two separate build directories:

~~~sh
python3 tests/performance.py BASELINE_CHECKOUT UPDATED_CHECKOUT
node tests/store_cache.mjs
tmp=$(mktemp -d)
clang++ -std=c++23 -fobjc-arc -framework Foundation -I Sources/GhostCore tests/snapshot_json.mm -o "$tmp/snapshot-json-test"
"$tmp/snapshot-json-test"
~~~

Each checkout needs its own dist/GhostCLI, libcapstone and server modules. Measurement logs for this revision are under dist/v45/performance.
