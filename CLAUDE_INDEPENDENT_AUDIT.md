# GHOST 9.1 Operation Integrity II: independent audit

Auditor: Claude (Opus 5.5), independent of the agent that implemented 9.0 ("Sol").
Input: GHOST 9.0 Operation Ascension, `fc4e964`, tag `ghost-9.0-operation-ascension`, preserved as `ghost-9.1-pre-audit-checkpoint`. Prior audited baseline: 8.1 `53e327c`.
Host: Apple M4, macOS 27.2.1. Branch: `audit/9.1-integrity-ii`.

## Summary

GHOST 9.0 is, for the most part, honestly scoped and more conservative than its feature list suggests. The native decompiler never produced an incorrect reconstruction in 12,800 independently generated builds, the MCP authorization model held up under an exhaustive tool sweep, and legacy-grant migration is genuinely default-deny.

The audit nevertheless found a **critical proof-soundness defect**: `ghost_proof_compare_functions` certified different 64-bit functions as equivalent (CA-01). It also found that the proof runtime **leaked solver memory until requests failed** (CA-02) and **raced z3-solver finalizers against a solver thread, aborting the entire MCP server** in most bursts of 100 proofs (CA-08). All three are repaired with failing-first regressions. A desktop layout defect (CA-09) and stale or path-specific documentation (CA-03, CA-04) were also fixed.

**Recommendation: release 9.1 as an Engineering Preview.** Not production-ready; not distribution-ready (ad hoc signature, no notarization).

## Sol's claims

| Claim | Verdict | Notes |
|---|---|---|
| 20 of 30 complete native reconstructions | **Confirmed** | Reproduced on 9.0 and 9.1 (`tests/audit_native_flow.py`). 64 inputs per build; the 9.1 campaign adds ~470 inputs on 12,800 new builds with 0 incorrect. |
| 1,280 successful semantic comparisons | **Confirmed** | 20 × 64. |
| Independent C holdout 2 → 11 of 42 | **Confirmed** | `tests/ascension_holdout_c.py` (11 correct-on-test-domain, 31 partial). |
| 66 of 72 fully modeled Lua register listings | **Confirmed, correctly scoped** | Register-listing completeness, not source reconstruction; Sol's documents say so. |
| 144 restricted Unicorn execution comparisons | **Confirmed with caveat** | 12 builds but only 6 distinct images (O1 = O2), so 72 independent executions. |
| Authorized LLDB breakpoint and watchpoint | **Confirmed** | Works on the pinned fixture. It is a development script, not a product debugger. Two documents still said it failed (fixed). |
| 88 default MCP read tools | **Confirmed** | Every tool exercised for authorization. |
| Five opt-in MCP write tools | **Confirmed** | Only these five carry `readOnlyHint: false`. |
| Real packaged Codex tool calls | **Confirmed** | Real `codex app-server`: discovery, a tool call, live revocation (no model inference). |
| Reproducibility across 2,075 signed bundle entries | **Confirmed** (one host) | Byte-identical manifests from two clean 9.1 builds. Signature is ad hoc. |
| Native proofs are sound within their projection | **Disproven** (CA-01) | Certified different 64-bit functions as equivalent. |
| Proof tooling is reliable | **Disproven** (CA-02, CA-08) | Failed after ~240 proofs; server aborted under bursts. |
| Sanitizer parser campaigns | **Weak** | 41 inputs per parser. 9.1 ran 83,840 executions with no findings. |
| Live ChatGPT integration | **Not verifiable** | Requires the user's workspace and Platform authorization; no call was made. |

## Confirmed defects

| ID | Severity | Summary | Status |
|---|---|---|---|
| CA-01 | Critical | Proof compared only the low 32 bits of a 64-bit return register; different functions certified equivalent | Repaired `1656ed8` |
| CA-02 | High | Z3 contexts never reclaimed; MCP proof requests timed out after ~240 | Repaired `1656ed8`, `2b859c3` |
| CA-08 | High | z3-solver finalizers raced a solver thread and aborted the MCP server | Repaired `2b859c3` |
| CA-09 | Medium | Assembly/IR/SSA/pseudocode rows wrapped in a narrow column | Repaired `da67510` |
| CA-03 | Low | Stale LLDB statements contradicted verified behavior | Repaired `2ebbe41` |
| CA-04 | Low | Developer home path embedded in shipped setup docs | Repaired `2ebbe41` |
| CA-05 | Low | Lua folding can change runtime error wording (debug names) | Documented |
| CA-06 | Info | Headline counts overstate independent coverage (144 → 72; 41-input fuzzing) | Reported |
| CA-07 | Info | UI merges helper stdout and stderr before JSON decoding | Open, latent |

Details, reproduction and root causes: `AUDIT_TRACKER.md`. Repairs: `REMEDIATION_REPORT.md`.

## Where the implementation is sound

These were challenged and held up, so no changes were made:

- **Proof provenance.** Proofs re-lift approved bytes, bind the project ID to the bytes, and deep-compare stored and fresh IR/SSA. Forgeries were refused.
- **Lifter semantics.** Zero extension, ARM and x86 flag polarity, shift masking and byte-register writes were checked against the source and by differential execution.
- **Authorization.** A post-computation `approved=1` recheck on every project in the request, linearized audit writes, SQL-level sharing filters and post-delivery revalidation. No disclosure in 545 calls.
- **Migration.** Default deny, enforced by triggers that also bind older servers.
- **Guest isolation.** Strict admission plus per-step successor checks.
- **Packaging.** Self-contained and reproducible.

## Architecture observations

- The native lifter parses Capstone's *text* output. It is fragile in principle, but in practice it declines every operand form it does not recognize. Its conservatism is the reason no incorrect reconstruction appeared. Moving to Capstone's structured operands would reduce fragility, but should be differential-tested against the current lifter first.
- The proof subsystem had two independent failure modes outside the solver math: projection semantics and solver-runtime lifecycle. Future proof work should keep `proof_differential.mjs` and the burst and memory tests as release gates.
- Report JSON size dominates latency and memory. Recorded in `CODEX_OPTIMIZATION_OPPORTUNITIES.md`; not changed.
- The numerous per-release documents now overlap heavily. A future cleanup could consolidate them. 9.1 prepended its sections and preserved history.

## New regression coverage

All in `tests/claude_audit/`, wired into `scripts/test.sh` (long campaigns opt-in):
`proof_projection.mjs`, `proof_differential.mjs`, `proof_tamper.mjs`, `proof_resource_leak.mjs`, `proof_runtime_memory.mjs`, `mcp_authorization_sweep.mjs`, `native_differential.py`, `lua_simplify_differential.mjs`, `legacy_store_migration.mjs`, `parser_fuzz.py`, `benchmark.py`. Fixtures: `fixtures/claude_audit/`.

## Benchmarks (9.1)

App to first window 0.66 s; CLI startup 11.5 ms; 37–55 k instructions/s; project save of a 3.6 MB executable 1.17 s; MCP p50 0.4–1.9 ms; 100 proofs in 4.0 s with flat memory. See `PERFORMANCE_REPORT.md`.

## Remaining blockers

- Developer ID signing and notarization (user credentials).
- Interactive desktop coverage of the remaining panes (needs Accessibility permission or a computer-use session).
- Live ChatGPT call (workspace and Platform tunnel authorization; steps in `RELEASE_READINESS.md`).
- Other macOS versions, Intel hosts, cross-host reproducibility.
- Stored 9.0 native projects must be re-saved before use in proofs.

## Reports

`AUDIT_TRACKER.md` · `SEMANTIC_CORRECTNESS_REPORT.md` · `FORMAL_PROOF_AUDIT.md` · `LUA_VERIFICATION_REPORT.md` · `SECURITY_AUDIT.md` · `MCP_VERIFICATION_REPORT.md` · `PERFORMANCE_REPORT.md` · `PACKAGING_VERIFICATION.md` · `REMEDIATION_REPORT.md` · `CODEX_OPTIMIZATION_OPPORTUNITIES.md` · `KNOWN_LIMITATIONS.md` · `RELEASE_READINESS.md`. Machine-readable results: `dist/v91/verification.json` (in the verification archive).
