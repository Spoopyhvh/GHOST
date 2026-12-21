# Codex optimization opportunities (recorded for Operation Efficiency)

Measured during the 9.1 audit. **Nothing here was implemented in 9.1.** MCP schemas are unchanged. Each item needs its own compatibility and authorization review.

| # | Observation (9.1 bundle, `fixtures/branches-arm64` unless noted) | Opportunity | Compatibility risk |
|---|---|---|---|
| 1 | `tools/list` is **132,243 bytes** for 88 tools, sent at every session start. | Shorter descriptions, shared `$defs`, an opt-in compact profile, or progressive discovery. | Clients that pin tool definitions; descriptions double as model guidance. |
| 2 | Every result is sent twice, as `structuredContent` and as serialized JSON text in `content` (wire size ≈ 2.2× the payload: `disassemble` 5,856 → 12,984 bytes; `get_ir` 5,223 → 11,330). | Send a short text summary when the client supports structured content. | Older clients that read only `content`. |
| 3 | `disassemble` default page (64 rows) and `get_ir` return full objects per row with repeated field names. | Columnar or tuple rows behind an opt-in format flag; smaller default pages. | Schema change; needs versioning. |
| 4 | Native reports are large (45 MiB JSON for a 65,536-instruction capture) and are parsed whole on first access (239 ms first `list_functions`). | Per-function storage or lazy sections in SQLite. | Store migration; proof provenance must keep re-lifting bytes, not trusting stored rows. |
| 5 | A worker parses the whole report per project switch (`load()` caches one project). | Small LRU keyed by `report_revision`. | Must keep the live `approved=1` check before every use. |
| 6 | Proof requests serialize per thread; one Z3 context per proof costs ~30 ms of setup. | Reuse is unsafe with z3-solver finalizers (CA-08). Consider a dedicated solver worker with an explicit context pool and no finalizers. | Soundness and isolation must be re-verified; keep `proof_runtime_memory.mjs` and the burst test. |
| 7 | Codex typically needs `list_functions` → `get_function` → `decompile` → `get_ssa` for one question. | The existing opt-in `ghost_get_function_context` already composes these; measure adoption before adding more composite tools. | Tool-count growth. |

## Status in GHOST 9.2 Operation Efficiency
| # | 9.2 outcome |
|---|---|
| 1 | Done: Compact (8 tools) and Standard profiles, enforced server-side. Full keeps the 88 tools unchanged. [MCP_COMPACT_PROFILE.md](MCP_COMPACT_PROFILE.md) |
| 2 | Done for compound tools: one text block, no `structuredContent`. Legacy tools are unchanged for compatibility. |
| 3 | Done for compound tools: row arrays with key legends, shared-text legends, bounded lists with refs. Legacy schemas unchanged. |
| 4 | Partly: warm compound requests avoid parsing through cached directories, call graphs, overviews and search indexes. Per-function storage in the project database was not attempted. |
| 5 | Done: LRU of three parsed reports per thread, bounded to 48 MiB serialized, with the approval check on every load. |
| 6 | Not done: proofs keep one context per proof (CA-02/CA-08 lifecycle unchanged). Concurrency is capped at two solver requests instead. |
| 7 | Done: `ghost_analyze` and `ghost_batch`. Adoption was measured in real Codex sessions ([A_B_BENCHMARK_RESULTS.md](../A_B_BENCHMARK_RESULTS.md)). |

Guardrails for that release: keep default-deny authorization in the same SQL statement or post-check as today, keep private evidence separate from project approval, keep the source re-lift gate for proofs, and rerun `tests/claude_audit/mcp_authorization_sweep.mjs` on both transports.
