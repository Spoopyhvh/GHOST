# Titan independent verification

## Formal comparisons and solver lifecycle

The proof verifier and generated-pair harnesses predate Titan. A separate verification run exercised the production translator on freshly compiled ARM64 and x86-64 programs. Apple Silicon executed ARM64 directly and x86-64 through Rosetta. The implementation contributor also ran this campaign, so its independence comes from the historical verification harness and execution oracle. The assessor was not organizationally independent. [Harness](../tests/claude_audit/proof_differential.mjs)

| Verification workload | Observed result |
| --- | --- |
| Four archived seeds, ARM64 and x86-64, O0/O1/O2 | 5,640 pair-builds. 2,150 equivalences received 6,503,750 full-return comparisons. All 1,355 reported differences replayed. Zero observed incorrect certificates or replay mismatches. 1,484 unsupported, 584 incompatible carriers and 67 inconclusive. |
| Four MCP routes for seven comparison cases | All 28 route verdicts agreed with expectations. Each available solver counterexample reproduced through independent execution. No stored proof verdicts after warm repeats. |
| Cancellation and concurrent requests | Six cancellations followed by a successful verification. A burst of 32 comparisons and 32 analyses completed without wrong verdicts or request failures. |
| Sustained mixed requests | 3,000 successful, zero wrong verdicts. Sampled peak and final MCP RSS 757 MiB. |
| In-process runtime | 3,050 proofs plus 60 decision-tree checks. Resident memory rose 48 MiB after warm-up. |

Reproduce the differential on the current CLI by running one process per build. Use 180 pairs for seeds 0x91f00d, 0x91f00e, and 0x91f00f and 400 pairs for 0x91f010. Replace the final argument with each of arm64-O0, arm64-O1, arm64-O2, x86_64-O0, x86_64-O1 and x86_64-O2 and give every output its own path.

```sh
node tests/claude_audit/proof_differential.mjs 0x91f00d 180 /tmp/ghost-proof-arm64-O0.json arm64-O0
node tests/efficiency/proof_gate.mjs 3000 dist/titan/proof/gate-3000.json
node tests/claude_audit/proof_runtime_memory.mjs 3000
```

The first MCP gate attempt encountered a sandbox denial when sampling the test server with ps. The authorized rerun sampled the actual process and exited successfully. Timings include host contention from other release work. Performance parity and long-term memory stability require separate controlled measurements. [Scope and lifecycle detail](FORMAL_PROOF_SOUNDNESS.md) · [Generated results and CLI digest](../verification/titan/proof-differential.json) · [MCP results](../verification/titan/proof-gate-3000.json) · [Runtime output](../verification/titan/proof-runtime-3000.log)

A separate reviewer checked all 198 typed expression annotations in a 400-function workload against their SSA ID, instruction and width. At the time of that review, the GhostEMU and GhostSYM entry points rejected the newly lifted operations outside their supported domains. The original regression checked 36 refusals, four supported controls and the corresponding evidence rows. The current regression validates support added after this review. [Consumer boundary regression](../tests/titan_runtime_boundaries.mjs)

The default 9.2 release suite completed on an isolated clean build. The final Titan integration gate completed with real HTTP, the optional guest suite, migration from an actual 8.1 store, strict MCP A/B and relocated packaging checks. Additional runtime verification rebuilt six reference interpreters and ran the signed-zero and source reconstruction campaigns. The disagreement inspector was exercised in a separately identified offline native UI session. [Titan release log](../verification/titan/release-titan.log) · [Optional runtimes](../verification/titan/optional-runtimes.md) · [Desktop interaction](../verification/titan/desktop/inspector-interaction.json)

The release UI's declaration editor was also exercised on a private offline project. From instruction 0x4 the editor saved the signature at function start 0x0. The neighboring function had no such declaration. Undo removed the annotation, redo restored it, and a user-assigned variable type appeared alongside the original modeled width. The packaged CLI independently read both persisted notes at the correct function start. [Native interaction and persistence](../verification/titan/desktop/declaration-interaction.json)
