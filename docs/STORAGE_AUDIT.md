# Project storage and authorization audit

GHOST 8.1 was tested against the preserved 8.0 input at `d2ee451`. The fixture inputs were copies of a repository-owned ARM64 object and a new UTF-8 Lua source. Every registry was created under a temporary directory. The suite exercised the real project manager and made an actual opt-in MCP annotation through the SDK. The concurrent handoff test called the production audit writer directly so it could choose the exact instant of withdrawal.

## Findings

| ID | Severity and evidence on 8.0 | Cause and repair | Regression |
|---|---|---|---|
| SI-01 | Critical. Migrating a registry without an approval column made its only project appear in the approved list. | The additive migration used a default of one. Fresh migrations create an unapproved row and retain the project ID, bytes and local visibility. Existing explicit grants keep their values. | `unknown-legacy-grants` |
| SI-02 | High. Verify identified a one-byte store mismatch. Saving the intact original returned success and kept the incorrect bytes. | The cache compared hash metadata against the incoming file. A cache hit now also compares the complete stored BLOB to the input. A mismatch reanalyzes the input and replaces the snapshot atomically. The annotation and privacy state survive. | `same-length-content-recovery` |
| SI-03 | Medium. Truncated cached info caused a fresh import of the intact original to fail with a JSON error. | The metadata fast path evaluated SQLite JSON extraction on invalid text. It now verifies JSON syntax before reading the engine revision. | `invalid-info-recovery` |
| SI-04 | High. Delivery could accept a worker page prepared under withdrawn grants. Counts and derived relationships can cover records outside its page. The 8.0 final writer accepted a stale success ticket in a controlled two-connection schedule. | Returning individual row checks could miss omitted records. A database revision advances on permission withdrawal. Tools and resources claim an authorized delivery by committing an audit entry conditional on the original revision and enabled/online state. The test exercises project, evidence and investigation withdrawal, disabling MCP, entering offline mode and granting access again before delivery. | `authorization-at-audit-commit` |
| SI-05 | High. An actual MCP annotation reported an audit error and still changed the note and undo history. | In 8.0 the note and successful audit were separate transactions. The five optional write tools now commit their edit, history and success audit in one transaction. An audit insertion failure rolls back the edit. | `mcp-annotation-audit-atomicity` |
| SI-06 | High. A damaged native report yielded an observation with a legitimate source hash and incorrect instruction bytes. A damaged Lua report yielded a parsed observation ending beyond the file. | Capture previously trusted the report after hashing the separate source BLOB. Capture checks the native byte interval against the actual bytes and validates Lua offsets against the byte length. Historical observations keep their original identities and revisions. | `evidence-matches-snapshot-bytes`, `lua-evidence-within-source-span` |

## Recovery and concurrent access

- Two independent processes submitted different evidence revisions against the same expected revision. Exactly one committed, the losing process reported a revision conflict, the new note became private and its history remained contiguous.
- A connection-local SQLite trigger paused the ordinary project UPSERT after its row change. The test terminated its own child with SIGKILL before commit. A new connection saw the entire previous report, grant, digest and revision. SQLite integrity checks passed and a retry retained the annotation.
- A preexisting incompatible table caused the production schema migration to fail. After reopening, the original logical schema and fixture BLOB matched. SQLite's WAL mode and file metadata may change even when the schema transaction rolls back.
- The approved read response takes effect at its successful audit write. Material already delivered to a client can be retained. An unrelated local withdrawal may reject an in-flight read. The client can retry with the current permissions.

Run from the audited repository after building both checkouts. The independent test runner exits with a nonzero status on discrepancies and emits JSON.

~~~sh
node tests/audit_store.mjs /path/to/built-8.0-checkout
node tests/audit_store.mjs
node tests/audit_store_upgrade.mjs /path/to/built-8.0-checkout
node tests/audit_store_bench.mjs /path/to/built-8.0-checkout .
node tests/store_cache.mjs
node tests/evidence.mjs
node tests/permissions.mjs
~~~

## Results and timings

Seven of the ten independent cases failed against 8.0. All ten passed against the rebuilt 8.1 engine. The SDK failure case covers both a statement abort and SQLite rolling back the whole transaction. The latter exposed a second rollback masking the original error during remediation. The final handler preserves the original diagnostic and records a rejected request when the registry permits it.

An online SQLite backup from a real 8.0 registry restored two stable project IDs into a separate UTF-8 path. The approved count remained one. Offline mode, two annotation states with undo/redo, two private evidence revisions, a linked investigation and its checkpoint survived refresh to 8.1. The captured evidence kept its original 8.0 engine revision. The source workspace stayed readable through 8.0. A separate 7.0-to-8.1 migration also passed.

Repeat private saves were timed on an M4 using a 512-byte fixture and copies with zero padding. Both checkouts observed the same original bytes. Each measurement includes one complete project-manager invocation and SQLite access. The benchmark alternates checkout order over 15 measured trials per size after initial import. It asserts that no import increments the report revision on a cache hit.

| Input | 8.0 median / p90, ms | 8.1 median / p90, ms |
|---|---:|---:|
| 512 bytes | 61.43 / 67.42 | 61.33 / 64.96 |
| 32 KiB | 60.89 / 63.46 | 60.75 / 62.27 |
| 4 MiB | 67.73 / 74.19 | 69.91 / 74.46 |

The larger case paid a 2.18 ms higher median while comparing the entire stored BLOB. The two small differences are below one millisecond. These single-host samples include process startup and concurrent audit activity. They measure an identical repeat-save workload, with no server throughput claim.

[Baseline cases](../dist/v81/baseline/storage.json) · [Repaired cases](../dist/v81/storage.json) · [Whole-registry restore](../dist/v81/storage-restore.json) · [Timing samples](../dist/v81/storage-performance.json)

## Operator recovery

A workspace migrated by an earlier release may already contain `approved=1`. Its stored value does not record whether a person granted access or a migration supplied the value. To review an older workspace locally, enable **Private offline mode**, list existing approvals with `ghost-project list`, and use `ghost-project revoke PROJECT_ID` for each unwanted grant. The complete local inventory is available through `ghost-project library`. Review shared research records separately. Return online when that review is complete.

The local `ghost-project backup DESTINATION` command snapshots the entire running registry, including original bytes, private evidence, approval decisions and audit history. Choose a new filename in a private directory on a filesystem that supports hard links. For example, use `ghost-project backup "$HOME/Backups/Ghost/project-review.sqlite3"` after creating the destination directory. The command opens the source read-only before migrations, pins a SQLite read transaction, performs an online backup, and checks database structure and foreign keys on the staged copy. It publishes the standalone file with mode 0600 and refuses to replace existing destinations. A backup is an unencrypted copy of the whole registry. Keychain credentials and other files outside the registry are excluded. The built-in verification command is `node tests/backup_store.mjs`. [Node.js 26.13.0 SQLite backup API](https://nodejs.org/download/release/v26.13.0/docs/api/sqlite.html#sqlitebackupsourcedb-path-options)

For a consistent backup of a running registry on this Mac, run the following command from a new, private backup directory. Supply the absolute registry path. The SQLite backup includes committed WAL frames. Restore and test on a copy in a separate directory by setting GHOST_STORE to that directory before launching the project manager.

~~~sh
/usr/bin/sqlite3 "/absolute/path/to/registry/projects.sqlite3" ".backup projects.sqlite3"
~~~

The digest verifies the saved source bytes. An evidence byte check establishes that the bytes at the reported file offset match the capture. It does not independently rederive the mnemonic or establish the truth of an analyst's annotation. Historical pre-digest rows retain their legacy status until reimport. Registry permissions assume control by the local macOS user. Existing audit records can be edited by an administrator with filesystem access. The failure tests simulated a controlled process termination and SQL write errors on disposable databases. Filesystem power-loss recovery, full-disk repair and malicious modification by the workspace owner remain outside these results.

[Privacy model](PRIVACY.md) · [Research-record semantics](EVIDENCE.md) · [Upgrade guidance](MIGRATION.md)
