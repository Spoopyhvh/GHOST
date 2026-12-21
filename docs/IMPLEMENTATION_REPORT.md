# Operation Titan development checkpoint

Development continues from verified 9.2 commit 5a315fa on a separate worktree. GhostCore now validates instruction evidence against the input slice, reconstructs more ARM64 integer forms and x86-64 register lanes, and emits selected assignments through a width-checked expression representation. An x86 decoder boundary repair recovered 18 missing metadata-backed starts across twelve linked zlib builds. The native report revision and dependent cache identities changed so saved analyses with old semantics can be distinguished and refreshed.

Compact evidence now supports paged requests for typed expressions, carrier-width constraints, direct-call ABI observations, candidate object field accesses, reaching stack stores and concrete frame overlap. The native workspace adds stack navigation, a local declarations editor and import of paired engine-comparison evidence. Existing project notes, authorization, undo and redo remain the persistence mechanisms for analyst edits.

GhostLab can preserve original and reconstructed C, object bytes, compiler flags, instruction identity, original and reduced integer inputs, expected and actual outputs on a controlled C-holdout mismatch. Bit-clearing replay retains the original discrepancy class, performs at most 128 reduction trials and publishes a content-addressed record by directory rename. Tests exercise minimization and deduplication on an intentionally divergent arithmetic expression. The corpus evaluator uses separate, hash-checked zlib sources and retains LLVM boundary comparisons. General program/source minimization and a cross-corpus failure query database remain future work.

[Baseline](TITAN_BASELINE.md) · [Roadmap and integration decisions](TITAN_ROADMAP.md) · [Coverage](DECOMPILER_COVERAGE_REPORT.md) · [Real-world results](REAL_WORLD_BENCHMARKS.md) · [Verification](INDEPENDENT_VERIFICATION_REPORT.md)

# GHOST 9.2 Operation Efficiency

Developed from the audited 9.1 commit `cc8bb25` (`ghost-9.1-operation-integrity-ii`), checkpoint tag `ghost-9.2-development-base`. The native engine, GhostLua, GhostProof and the evidence model are unchanged. 9.2 adds an orchestration and delivery layer on top of them. Engine and proof revisions stay at 9.1.0, so saved 9.1 projects remain proof-ready. Release strings are 9.2.0.

## Architecture
```
MCP client ──► GhostMCP primary thread ── profile registry (compact|standard|full)
                 │  accessRevision → admit → execute(worker) → revalidateAccess(__access)
                 │  → revalidateEvidence/Knowledge → approved-project check → recordRequest
                 │  (linearized) → compact text | legacy structured+text → recordEfficiency
                 ▼
          worker pool (4) ── bounded queue (64) · solver cap (2) · cancel · per-tool timeouts
                 │
          compound.mjs ── Context: project rows, lazy report load (LRU 3 / 48 MiB),
                 │        per-report indexes, request memo, content-addressed cache
                 ├─ GhostCore report · GhostIntelligence behavior/flow · GhostLua report
                 ├─ evidence.mjs (shared records and investigations only)
                 └─ proof_compare_functions (captureVerifier re-lift → Z3, never cached)
```

## Files
| file | role |
|---|---|
| `server/efficiency/compound.mjs` | the eight compound tools, response sealing, budgets, legends, references, unchanged markers |
| `server/efficiency/cache.mjs` | persistent content-addressed cache with integrity checks, LRU bounds and statistics |
| `server/efficiency/common.mjs` | canonical digests, token estimate, detail budgets, reference grammar, per-report indexes, immediates |
| `server/efficiency/profiles.mjs` | profile definitions and resolution |
| `server/efficiency/access.mjs` | delivery-time authorization of everything a compound result touched |
| `server/efficiency/stats.mjs` | efficiency and session tables, settings, report |
| `server/ghost.mjs` | profile enforcement, compound envelope, statistics, worker pre-spawn |
| `server/workers.mjs` | queue, solver cap, cancellation, metadata side channel, pre-spawn |
| `server/store.mjs` | `storeDir`, efficiency install, bounded parsed-report LRU |
| `server/admin.mjs` | `efficiency-stats`, `efficiency-set`, `efficiency-reset`, `cache-stats`, `cache-clear` |
| `Sources/GhostUI/EfficiencyView.swift`, `Workspace.swift` | Efficiency workspace and toolbar entry |
| `skills/codex/ghost-analysis/`, `skills/claude-code/ghost-analysis/`, `scripts/install-skill.sh` | client skills and installer |
| `tests/efficiency/*` | fixtures, A/B protocol and model benchmarks, cache benchmark, security suite, proof gate, memory profiles, settings test |
| `scripts/package-efficiency.sh` | release packaging |

## Compatibility
- Full profile = the exact 9.1 read catalog (88 tools, schemas unchanged) + 8 compound tools. Writes are unchanged and opt-in. Tests that pinned 88/89/93 tools now assert the exact name sets (`tests/efficiency/tool-catalog.json`).
- Legacy tool responses are unchanged (`structuredContent` + identical text).
- Store: new tables `mcp_efficiency` and `mcp_sessions`, new settings keys, and a separate `analysis-cache.sqlite3`. Existing tables are untouched. 9.1 and 8.1 stores open unchanged (`legacy_store_migration.mjs`, `upgrade_store.mjs`).

Defects found and fixed during development: [OPERATION_EFFICIENCY_TRACKER.md](OPERATION_EFFICIENCY_TRACKER.md).

# GHOST 9.0 Operation Ascension

The engineering preview continues the 8.1 history. The development tag and original signed archives remain recoverable. Source migrations use copies in tests. Saved project IDs continue to identify original bytes and analysis settings. The local review preserves affirmative historical records and pauses their effective sharing until reviewed.

| Area | GHOST 8.1 | GHOST 9.0 |
|---|---|---|
| Unchanged native evaluation | 5 modeled of 30 and 320 matching inputs | 20 modeled of 30 and 1,280 matching inputs |
| Separate native C holdout | 2 modeled of 42 | 11 modeled of 42 and 3,179 matching comparisons |
| Local memory | Disjoint naturally aligned frame slots | Overlapping initialized bytes and joins in confined leaf frames, with endianness and instruction provenance |
| Native proofs | Reaching-definition, width and producer checks on cached analysis | Same checks plus a fresh, scoped source lift and byte-level Z3 return analysis |
| Lua debug prototype coverage | 50 of 72 fully modeled register listings in the new corpus | 66 of 72, with captured-cell close effects, typed result lists and name provenance |
| Guest execution | Owned fixed fixtures | Digest-approved local ARM64/x86-64 freestanding arithmetic leaves, with bounded typed register and memory surfaces |
| Debugger | Authorized fixed LLDB script | Reverified source-pinned fixture, breakpoint and watchpoint with the supported macOS workflow |
| MCP | 88 default reads and five opt-in edits | Same defaults and schemas, plus one separately enabled paginated function investigation read |
| Registry and native UI | Local database and per-project flags | Default-deny historical review, verified SQLite backup, Coverage tab with diagnostic navigation |

User-defined signatures remain attributed declarations. General function types, external aliasing, arbitrary native or Lua source regeneration, broad guest loading, persistent debugger sessions and multi-project window state remain incomplete. The optional guest and LLDB workflows remain local. [Measured semantics](DECOMPILER_COVERAGE_REPORT.md) · [Lua results](LUA_SEMANTIC_REPORT.md) · [Execution verification](EXECUTION_VERIFICATION.md) · [Release gate](RELEASE_READINESS.md)

# GHOST 8.1 Operation Integrity

This engineering preview stabilizes existing code paths. It repairs proof certification, grant migration and atomic delivery, source and evidence integrity, instruction and language semantics, snapshot replay, solver relocation and a blank native workspace. The earlier release records below describe their historical checkpoints. For current scope and measurements consult the [independent audit](INDEPENDENT_AUDIT_REPORT.md), [remediation record](AUDIT_TRACKER.md) and [release decision](RELEASE_READINESS.md).

# GHOST 8.0 engineering preview

This checkpoint preserves the 7.0 repository and project storage. It improves executable-backed verification, local stack lifting, Lua semantics, packaging and security. The working branch retains the reproducible baseline at ghost-7.0-audited-input. Verified on Apple M4, macOS 27.2.1, Apple Clang 21 and Apple LLDB 2103.

## Independent baseline

The detached 7.0 build repeated the original 1,800 native semantic comparisons, 50 Unicorn cases, Z3 finite-array proofs, approval and privacy tests, persistent evidence and investigations, language cases and sanitizers. Authenticated HTTP and stdio passed. The first detached run from a lexical /tmp path reproduced a Node permission error. It passed from the physical path without changing the baseline source. The current launchers also pass a clean relocation test through a symlink alias.

A 7.0 registry migrated with its two original project IDs, one explicit approval, one private project and a retained annotation. All 88 read tools and five opt-in writes have identical names, input and output schemas, and annotations. Codex discovered the tools and made an analysis call against an approved fixture.

## Scope and results

| Work area | Implementation and verification | Outstanding acceptance work |
|---|---|---|
| Isolated execution | Real freestanding Mach-O segments mapped from the repository-pinned compiled fixture. Two ISAs, two optimization levels and 64 oracle comparisons. W^X, zero fill, ABI frame setup, guards, bounded steps, snapshots and replay tested. | General project intake, relocation application, modeled external dependencies, and other native formats. |
| Native memory and decompilation | Aligned disjoint four- and eight-byte stack slots in the native IR, SSA, pseudocode, evidence and proof paths. Two ISAs, 256 compiled comparisons, an exact cross-ISA proof and an independently replayed counterexample. | Byte-level aliased memory, arbitrary pointers and heaps, and full indirect, floating-point and interprocedural reconstruction. |
| Lua | New closure capture identity, provenance and lexical lifetime tracking. Supported open-arity calls, returns, varargs and tail calls use conservative local tuple tracking on stock Lua and LuaJIT. | Model cleanup actions, open table writes, general control-flow joins and Luau. |
| Authorized debugging | Apple LLDB built and resolved the local fixture's source breakpoint. Both default and explicitly authorized runs captured OS refusal. | debugserver could not pause the process. Source and instruction stepping, watchpoints, memory inspection and crash diagnosis remain unverified. |
| Portable packaging | Bundled verified Node 26.13.1, full upstream notice, relative runtime resolution and SBOM. App launch, CLI, Lua, Z3 and MCP verified from a relocated and signed app with no global Node on PATH and an inert preload environment. | Test runtime behavior on macOS 14 and other supported releases. Distribution signing and notarization remain open. |
| Independent evaluation | Four held-out compiler objects, 20/20 function starts, 334/334 instruction boundaries, 72/72 supported direct CFG edges and 162 correct reconstructed execution cases. | External and larger corpora, function matching evaluation and performance across hosts. |
| Security | Canonical launch paths, bounded stdio, UTF-8 result sizing, live project-list grant rechecks and atomic write permissions. Added targeted negative checks and reran Guard with both sanitizers. | Long-running fuzzing, hard cross-worker memory bounds, distinct client identity and tamper-evident local audit. |
| Native workspace | The signed desktop copy showed an eight-byte stack read, linked to its reaching store, and opened the Lua 5.4 fixture directly in Bytecode. | Guest and debugger workspaces remain deferred pending stable engine workflows. |
| MCP and account integration | Existing memory dependency and function proof tools now provide stack slot evidence. Both transports passed and checked cross-project proof revocation. | This environment lacks a configured tunnel client and authorized account connection. The operator must provision the workspace-associated tunnel and finish the private plugin flow. |

## Reproduce

Build with scripts/build.sh. Run the regression suite with scripts/test.sh and the defensive suite with scripts/guard.sh. Run the two optional Unicorn suites under normal local JIT permissions after scripts/install-emulation-lab.sh. The bundled executable path for Codex is GHOST.app/Contents/Resources/GhostMCP. The verification archive contains local and authenticated HTTP logs, migration, tool schema comparison, desktop checks, the paired held-out reports and security negative tests. The app includes the macOS binary and C++ CLI for Apple Silicon, official Node runtime, and headless launchers.

[Roadmap](MASTER_ROADMAP.md) · [Limits](KNOWN_LIMITATIONS.md) · [Benchmarks](QUALITY_BENCHMARK.md) · [Threat model](THREAT_MODEL.md) · [Security verification](SECURITY_AUDIT.md) · [MCP setup](MCP_SETUP.md)

## Operation Eclipse

The Lua worker now derives executable same-dialect function expressions directly from decoded prototypes. Its evidence reaches the existing native workspace and Compact MCP tools. The workspace separates executable source from register listings, links source lines to instructions and exposes constants, cells, calls and effects. A source scratch edit saves a new file for analysis. Existing appearance preferences apply.

Build using `scripts/build.sh`. Run `scripts/test.sh` with the six pinned interpreter trees supplied through GHOST_LUA_COMPILERS. On a clean checkpoint, `scripts/package-titan-preview.sh eclipse` builds the app archive, source archive, history bundle, SBOM and checksums under dist/eclipse-packages. The bundled CLI and MCP service use the local Lua worker. See [the coverage report](LUA_DECOMPILER_COVERAGE.md).
