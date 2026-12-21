# Operation Efficiency tracker (GHOST 9.2)

**Development base:** audited GHOST 9.1 Operation Integrity II, commit `cc8bb25` (tag `ghost-9.1-operation-integrity-ii`). Recoverable checkpoint tag `ghost-9.2-development-base` → `cc8bb25`. Branch `efficiency/9.2-operation-efficiency`. The vulnerable 9.0 baseline (`fc4e964`) was not used. `main` was not modified. No branch was deleted and no history was rewritten. Stale worktree records whose directories no longer existed were pruned (`git worktree prune`).

## Baseline reconciliation
The brief summed 6,414 + 800 + 5,585 = 12,799 against 12,800 builds. Recounting the four raw per-seed files (`dist/v91/native/nd91-*.json`, per build configuration) gives complete-correct 6,414, correct-partial-projection 800, partial 5,585 and **unsupported 1**, which totals 12,800, with 0 incorrect. The missing build is the single `unsupported` classification. `dist/v91/verification.json` already records it. The 9.1 summary omitted it from the headline list.

## Milestones
| # | milestone | status | evidence |
|---|---|---|---|
| 1 | Locate and verify the 9.1 branch, tags and evidence; checkpoint; branch | done | tags above; `dist/v91/verification.json` |
| 2 | Measure real Codex overhead | done | `tests/efficiency/codex_session.py`; probe on the 9.1 server: 2 calls, 90,881 input tokens, 19,089-token catalog listing |
| 3 | Three profiles with server-side enforcement | done | `server/efficiency/profiles.mjs`; `tests/efficiency/settings.mjs`; Compact legacy call → "Tool not found" |
| 4 | Eight compound tools on existing engines | done | `server/efficiency/compound.mjs`; [MCP_COMPOUND_TOOLS.md](MCP_COMPOUND_TOOLS.md) |
| 5 | Detail levels, budgets, legends, refs, unchanged markers | done | `seal`/`fit` in compound.mjs; A/B quality check (0 facts lost) |
| 6 | Persistent content-addressed cache | done | `server/efficiency/cache.mjs`; [CACHE_ARCHITECTURE.md](CACHE_ARCHITECTURE.md) |
| 7 | Incremental investigation state | done (read side) | `ghost_resume` `since`/`checkpoint`; `known` digests. Agents cannot write checkpoints over MCP; see Known limitations |
| 8 | Batching, backpressure, solver cap, cancellation, timeouts | done | `server/workers.mjs`; proof gate; exhaustion test |
| 9 | Codex skill and Claude Code skill | done; Codex discovery verified | `skills/`, `scripts/install-skill.sh`; `skillListed: true` in all B sessions |
| 10 | Efficiency workspace in GHOST.app | done | `Sources/GhostUI/EfficiencyView.swift`; `dist/v92/desktop/efficiency-workspace.png`; controls verified through `tests/efficiency/settings.mjs` |
| 11 | Controlled A/B benchmark (protocol and model) | done | [A_B_BENCHMARK_RESULTS.md](../A_B_BENCHMARK_RESULTS.md) |
| 12 | Efficiency security audit | done | [SECURITY_REGRESSION_REPORT.md](SECURITY_REGRESSION_REPORT.md) |
| 13 | Formal proof gate | done | [SOLVER_STABILITY_REPORT.md](../SOLVER_STABILITY_REPORT.md) |
| 14 | Full regression suite | see [RELEASE_READINESS.md](RELEASE_READINESS.md) | `dist/v92/logs/release-9.2-test.log` |
| 15 | Packaging, SBOM, checksums, tag | see [RELEASE_READINESS.md](RELEASE_READINESS.md) | `dist/GHOST-9.2-*` |

## Defects found during 9.2 development (each with permanent coverage)
| id | defect | fix | regression |
|---|---|---|---|
| E-01 | `ghost_batch` with an unapproved batch-level `project` returned per-operation errors instead of rejecting the request | authorize the batch project before any operation | `tests/audit_mcp.mjs`; security suite §2 |
| E-02 | A full repeat with `known` digests could never collapse to one marker, because per-function substitution changed the whole digest first | check the whole-result digest first | A/B workload 9 (strict quality gate) |
| E-03 | Compound legends were lost across the worker boundary (class `toJSON` dropped by structured clone) | convert legends to plain objects before sealing | smoke and A/B outputs |
| E-04 | Compound `compare` read a nonexistent `projectedBits` field | report the solver's `analysisProjectionBits` | proof gate |
| E-05 | Signature summaries said "returns low 32 bits", which can read as a full-return claim | `sig.projection` says the upper bits are not described | review; skill text |
| E-06 | `tests/packaged-runtime.mjs` (9.0) passed its 10 s timeout as an ignored third argument to `callTool` | pass options as the second argument | the test itself |
| E-07 | Parsed-report LRU bounded at 192 MiB of JSON could triple per-worker memory on large inputs compared with 9.1 | bound at 48 MiB serialized; large reports keep one entry | memory profiles |
| T-01 | (test harness) the proof gate's cancellation probe passed the abort signal in an ignored position and cancelled nothing | fixed; the gate now asserts at least one cancellation | proof gate |

## Process note
While building the 8.1 migration baseline, I symlinked the repository's `node_modules` into the 8.1 worktree. The 8.1 build runs `npm ci`, which emptied the shared directory and failed the first release run at step 6. Dependencies were restored from the committed lockfile with the repository's own `npm ci` step, the app was rebuilt, and the suite was rerun from the start. No source file was affected.
