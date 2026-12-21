# Titan regression evidence

The native proof gate still independently re-lifts the authorized original bytes. The current revision rejects saved reports with an older engine revision. Tests reject coherently forged IR/SSA and both forms of altered capture bytes, require native replay of supported differences, and cover the full architectural return width. No ordinary analysis request initiates a proof. The new Compact queries reuse the existing project-scoped evidence operation and its delivery-time authorization.

The release gate exercised stdio and HTTP authorization, write opt-in, private evidence restrictions, live grant revocation, store migration, interrupted saves, cache integrity, proof cancellation and Unicode bundle relocation. A separate 8.1 store test exercised migration rollback, holding ambiguous grants, legacy-server denial and shared-record preservation with disposable stores.

AddressSanitizer and UndefinedBehaviorSanitizer passed the native validation script. The seeded parser campaign reported zero findings over 120.5 seconds, including 1,240 native sanitizer invocations. ThreadSanitizer ran 192 concurrent C ABI calls on six threads with identical output. A separate 120.4-second campaign on the final decoder ran 1,165 native parser invocations and reported zero findings. The final sanitized suite also exercised the odd-padding regression and both new arithmetic differential suites. [Final fuzz run](../verification/titan/parser-fuzz-final.log)

These are bounded experiments on specific inputs. They do not establish absence of defects.

[Sanitizer suite](../verification/titan/address-undefined-sanitizers.log) · [Fuzz run](../verification/titan/parser-fuzz.log) · [Thread sanitizer](../verification/titan/thread-sanitizer.log) · [Legacy grants](../verification/titan/legacy-grants.log) · [Proof results](FORMAL_PROOF_SOUNDNESS.md)

# Efficiency security regression report (GHOST 9.2)

Caching, batching, evidence references, unchanged markers and persistent statistics each create new paths to project data. Every check uses disposable stores with synthetic projects; canaries (`CANARYB`, `canaryb`, `PRIVATE_FIXTURE`) mark data that must never be delivered. No real project data was used.

Suites: `tests/efficiency/security_regression.mjs` (15 groups) · `tests/efficiency/proof_gate.mjs` · `tests/efficiency/settings.mjs` · 9.1 `tests/claude_audit/mcp_authorization_sweep.mjs` (stdio, stdio+writes, HTTP+writes; now covers the compound tools) · `tests/audit_mcp.mjs` (every tool rejects unknown arguments and every project-taking tool denies an unapproved project) · `tests/permissions.mjs` · `tests/protocol.mjs`. Release-run output: `dist/v92/security-regression.json` and `dist/v92/logs/release-9.2-test.log`.

| risk | test | result |
|---|---|---|
| Profile used as authorization | Compact server receives a legacy tool call | rejected ("Tool not found"); all compound tools still run full authorization |
| Unapproved project | 11 probes across all 8 tools, including batch-level and per-operation projects, binary and function compare, digest replay | all rejected; no canary in any response; search across projects returns 0 hits |
| Private evidence and investigations | detailed analysis of a function with a private record; `ev:` / `inv:` references to private records; resume of a private investigation; search for private notes | never returned; per-reference errors only |
| Access after revocation | warm cache, then revoke: analyze, overview, evidence, compare, resume, `known` replay | all denied; revoked project absent from search; re-grant restores |
| Concurrent revocation | 48 analyses in flight, revoked part way | 0 successes delivered more than 250 ms after the revocation returned; 0 `ok` audit rows after the revocation |
| Stale authorization decisions | evidence sharing withdrawn between two resume calls | withdrawn record disappears from resume and analyze immediately |
| Invalid continuation and references | malformed ref, stale `rev`, ref copied from another project, oversized byte range | schema rejection, stale-reference error, scoped to the caller's project, per-reference error |
| Digest as credential | a valid `known` digest replayed against an unapproved project | rejected before any unchanged marker |
| Unauthorized batch operations | unknown tool (`shell`), nested batch, 17 operations, unknown argument (`path`), 16 duplicates, 3 formal comparisons | schema rejection ×3; per-operation invalid-argument error; 15 duplicates collapsed; third formal comparison refused |
| Oversized requests | 129-character query; 70 KB request | schema rejection; the stdio session closes by design (64 KiB framing limit); other and new sessions unaffected |
| Oversized responses | 8 functions at `detailed` and at `brief` | detailed within budget; brief marked `truncated` with omission markers; all 8 analyses present |
| Modified analysis reports | stored report edited (rename) | new revision; cached result not served; old references stale |
| Forged provenance | coherent forged IR/SSA making `low_only` match `ident` | `unsupported` through `ghost_compare`, `ghost_batch` and `proof:` references; never `proven-equivalent` |
| Cache corruption | value bytes altered in stored rows; cache file overwritten with garbage | rows recomputed with identical digests; file replaced; same results |
| Interrupted cache writes | SIGKILL ×3 during 40 cold analyses each | `PRAGMA integrity_check` ok; 0 row-digest mismatches; next analysis correct |
| Concurrent cache access | 2 servers × 24 analyses, cold cache | 0 mismatched digests |
| Resource exhaustion | 160 concurrent detailed analyses | 4 running + 64 queued served; the rest receive "Analysis queue full"; no other errors; server responsive |
| Emergency disconnect | `ghost-project disable` mid-session | compound and batch calls denied; enable restores |
| Offline mode | `ghost-project offline` | calls denied; new servers refuse to start |
| Original inputs | SHA-256 of every fixture before and after; `verify` on stored sources | unchanged; 4/4 verified |
| Cross-client leakage | per-session state is never used for authorization: results are content-addressed and re-checked per request; two concurrent servers share only derived cache rows | covered by the concurrent-cache and digest-replay tests |
| Cross-project cache leakage | keys include project id and source hash; delivery checks every touched project | covered by unapproved-project and search tests |

## Compound authorization design
1. Each compound handler records every project, evidence record and investigation it touched (`__access`).
2. The primary thread re-checks all of them against `approved=1` and `shared=1` with joined project approval (`server/efficiency/access.mjs`), then runs the existing evidence and knowledge revalidation and the approved-project check.
3. `recordRequest` writes the audit row only if the visibility revision, enable and offline settings are unchanged since the request began (unchanged from 9.1), which linearizes delivery against revocation.
4. Cache hits and `unchanged` markers take the same path. A digest only shortens a response that is already authorized.

## Results
See the release run in [RELEASE_READINESS.md](RELEASE_READINESS.md). Observed disclosures: **0**. Authorization regressions: **0**.
