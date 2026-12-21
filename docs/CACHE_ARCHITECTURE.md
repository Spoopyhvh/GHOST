# Analysis cache (GHOST 9.2)

`server/efficiency/cache.mjs`. A persistent, content-addressed store of **derived** analysis. It never contains original bytes, evidence notes, investigation content, formal proof verdicts or errors.

## Storage
- SQLite file `analysis-cache.sqlite3` beside `projects.sqlite3` in the store directory (mode 0700 directory, WAL, `synchronous=NORMAL`). It is separate from the project database, so damage or clearing cannot affect projects.
- Table `entries(key, kind, project, bytes, digest, value, created, accessed, hits)` and `stats(name, value)`.
- An in-memory tier per thread: 64 entries / 32 MiB, with LRU eviction. A single value larger than 8 MiB is not persisted. Each caller receives a deep copy.

## Keys
`key = SHA-256(canonical JSON of {schema, server version, kind, project id, source SHA-256, report revision, native engine revision, request configuration, dependency project identities})`.

| kind | configuration | dependencies |
|---|---|---|
| `native-fn` | function address | – |
| `lua-fn` | function id | – |
| `overview`, `directory`, `callgraph` | – | – |
| `search-index` | digest of the project's notes (names, comments, bookmarks, types, signatures) | – |
| `compare-binaries` | other project id | other project's source hash, revision, engine |

User renames and annotations are applied **after** retrieval from live notes (`ghost_analyze`, `ghost_overview`), or they are part of the key (`search-index`). Shared evidence and investigations are always read live and re-checked at delivery.

## Invalidation
Any change to source bytes (new project id), report revision (re-analysis; `ON CONFLICT` increments it), engine revision, cache schema, server version, configuration, notes digest (search) or a dependency's identity produces a different key. The old entry is then unreachable and ages out through LRU. `tests/efficiency/security_regression.mjs` edits a stored report and verifies that the next analysis reflects the edit and that references issued against the old revision fail as stale.

## Integrity
- Every value carries its own SHA-256 and is verified on every disk read. A mismatch deletes the row, counts a `corrupt` event and recomputes.
- At open, `PRAGMA quick_check` runs. A file that is not a valid database is replaced (it holds only derived data).
- Writes happen inside `BEGIN IMMEDIATE … COMMIT`. A killed process leaves either the old or the new row. The security suite sends SIGKILL three times during cold-cache writes, then runs `PRAGMA integrity_check` (`ok`) and re-verifies every row digest (0 mismatches).
- Several servers and workers share the file through WAL with a 5 s busy timeout. In the suite, two servers with four workers each computed 24 analyses concurrently with identical digests.

## Bounds and eviction
The default limit is 256 MiB of values (16–8192 MiB, set in the Efficiency workspace or with `ghost-project efficiency-set cache-limit-mib N`). After each insert, entries are evicted least-recently-accessed first until the total is at most 90% of the limit.

## Authorization
The cache sits **below** authorization. A hit is returned to the same MCP wrapper as a fresh computation, which re-checks project approval, record sharing, offline and disable state, and the visibility revision before delivery. A revoked project's cached entries are unreachable through MCP immediately. The suite verifies this for analyze, overview, evidence, compare, resume and `known`-digest replays.

## Formal proofs
Not cached. Each `formal: true` comparison or `proof:` reference re-lifts the approved original bytes through `captureVerifier` and re-solves. The proof gate checks that no cache row contains a verdict. Transient solver failures are therefore never stored, and a cache hit cannot bypass provenance checks.

## Operations
- `ghost-project cache-stats`: entries, value bytes, file bytes, per-kind totals, cumulative hits, misses, stores, evictions and corruptions.
- `ghost-project cache-clear [PROJECT]`: deletes all entries or one project's, then checkpoints the WAL and runs VACUUM.
- `ghost-project efficiency-set cache-enabled on|off`: when off, every request recomputes (counted as `skipped`).
- GHOST.app → Efficiency: toggle, limit stepper, size display, Clear Cache with confirmation.

## Also cached per thread (not persisted)
- Parsed reports: LRU of 3 by project, bounded to 48 MiB of serialized JSON (large reports keep one). The approval check runs on every load.
- Per-report indexes (function by address, containing-function binary search, instruction ranges, call and xref maps), held in a `WeakMap` for the life of the parsed report.
