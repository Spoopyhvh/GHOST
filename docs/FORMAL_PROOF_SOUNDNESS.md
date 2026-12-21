# Formal proof soundness

## 9.1 return-register scope

A native certificate now concerns the whole architectural return register: 64 bits on ARM64 and x86-64, 32 bits on IA-32. When GhostCore analyzed a function in its low 32-bit projection, the translator widens it soundly: every accepted 32-bit write zero-extends on both 64-bit ISAs, and an entry register that reaches the return unchanged keeps all 64 bits. A 32-bit and a 64-bit analysis of the same carrier can therefore be compared. Before 9.1 the translator compared only the projected low word and certified different 64-bit functions as equivalent (audit finding CA-01). The result now reports `analysisProjectionBits` for each side and states the register width in `scope`.

The provenance gate below is unchanged and was retested: coherently forged IR/SSA and altered stored bytes (with or without an updated digest) are refused. See [FORMAL_PROOF_AUDIT](FORMAL_PROOF_AUDIT.md).


GHOST 9.0 binds native MCP proofs to the original approved capture. The handler reads the immutable saved bytes under a live grant, verifies the source digest, and recomputes the project ID using its format mode, slice and instruction budget. The bundled GhostCLI re-lifts the bytes under a bounded child-process deadline. The selected function interval must identify one executable section. Version, addresses, operations, widths, ordered arguments, definitions and use relationships must agree with the saved evidence. The translator also independently checks the return definition actually reaches the modeled return. Any disagreement produces an unsupported result. Final project and visibility checks still apply before delivery.

Both operands need analysis from the current producer. Older reports remain readable. Save intact original bytes using the existing analysis settings to refresh derived evidence. This keeps the existing project identity, annotations and research records. When using a previously reviewed grant, reanalysis can keep its current state. [Grant review](LEGACY_GRANT_REVIEW.md)

## Local byte projection

The modeled frame follows the original stack adjustment and confines four- and eight-byte accesses to initialized local storage. Overlapping accesses split into independently tracked byte versions. Extraction and assembly preserve data endianness. Guarded stores in supported direct control-flow alter the individual byte SSA versions before the join. The executable reconstruction and bounded scalar interpreter evaluate those joins. The native Z3 translator certifies straight-line returned values for the supported register, disjoint-slot and local byte operations. It assumes entry carriers correspond by the supplied order and width. Stack bytes are unobservable outside the proved frame. External aliasing, memory escape, indirect flow, arbitrary callees and native path-sensitive equivalence remain outside this certificate.

The wire test proved that ARM64 and x86-64 implementations that overwrite the high word of a local value agree. Changing one to overwrite the low word returned a counterexample. The independent formula and independently compiled execution on both architectures reproduced the solver's different return values. The wire tests also rejected a damaged operand width, stale producer versions, a changed decoder profile and a consistently modified IR/SSA pair that disagreed with the saved bytes. [Cross-ISA witness](../dist/v90/byte-proof.json) · [Stored-evidence regression](../dist/v90/proof-critical.json)

Authored scalar and finite-array specifications remain explicit trusted semantic input models. An unsatisfiable permitted domain, resource exhaustion or a solver unknown is inconclusive. A bounded finite enumeration in GhostSYM is empirical and cannot certify arbitrary input domains. The original unknown-result and contradictory-constraint tests still run. A caller with write access to the workspace and trusted executables is part of the local trust boundary. [Existing audited cases](SEMANTIC_CORRECTNESS_REPORT.md) · [Current proof tests](../tests/ascension_byte_proof.mjs)

The expanded red test exposed the limit of the 8.1 protection. A disposable saved report whose IR and SSA were coherently edited still returned a false equivalence at that tag. The same check returned unsupported under the new source-replay gate. The old single-width, stale-producer and unchanged-source tests also passed on the candidate. [8.1 red run](../dist/v90/baseline/proof-expanded-red.json) · [9.0 result](../dist/v90/proof-critical.json)

## Titan candidate verification

The native comparison still observes the full architectural integer return register under the specified positional correspondence of entry carriers. Supported leaf-local stack effects may contribute to that return. External memory, general register state, faults, and arbitrary calls are outside this observation model. The new arithmetic operations remain outside the proof translator's allowlist. The ARM64 and x86-64 regression suites exercise explicit refusal even when the decompiler folds a new instruction to a constant.

The archived campaign comprises 940 generated source pairs compiled under six configurations, yielding 5,640 pair-build evaluations. For each equivalence verdict, the independent harness executed the original compiled routines on 55 × 55 inputs. For each difference verdict, it ran the original routines on the solver's witness and checked both predicted full-register results. Each pair-build was freshly lifted by GhostCLI. This harness calls the translator directly. The separate MCP gate exercises approved-blob re-lifting and live request routing.

| Outcome | Archived 9.1 | Titan candidate |
| --- | ---: | ---: |
| Proven equivalent | 2,150 | 2,150 |
| Proven different | 1,355 | 1,355 |
| Unsupported translation | 1,516 | 1,484 |
| Incompatible entry carriers | 552 | 584 |
| Inconclusive | 67 | 67 |
| Observed incorrect equivalence results | 0 | 0 |
| Witnesses with incorrect native replay | 0 | 0 |

The final 10.0-titan.2 CLI completed 6,503,750 return-value comparisons for equivalence verdicts and independently replayed all 1,355 witnesses. These finite checks cover the generated corpus. Inconclusive outcomes include solver resource limits. Counts alone cannot identify which pairs changed status. [Candidate results by architecture, optimization and seed](../verification/titan/proof-differential.json)

The Full-profile MCP gate exercised seven CA-01 comparison cases through four routes. Three native counterexamples reproduced the expected differences, including a change confined to the upper 32 bits. Five warm repeats left zero proof verdicts in the persistent analysis cache. Both partial comparisons were refused. Cancellation interrupted six of six attempts, and the next request returned the expected verdict. A concurrent burst completed 32 proofs and 32 analyses without error. [MCP gate output](../verification/titan/proof-gate-3000.json)

The sustained workload completed 1,500 formal comparisons, 750 analyses and 750 searches in waves of eight. All 3,000 requests succeeded with zero incorrect observed verdicts. Elapsed time was 17.5 seconds, or 171 mixed requests per second. MCP resident memory started at 507 MiB, peaked at a sampled 757 MiB and remained at 757 MiB after 1.5 seconds idle. The archived 9.2 run recorded 17.4 seconds and 509/750/750 MiB respectively. The first Titan snapshot recorded 31.2 seconds with concurrent compilation and verification. The final run and the historical run are single observations under uncontrolled host load. Resident growth during this finite interval warrants longer measurement before attributing it to solver retention or declaring a plateau.

The separate in-process CA-02/CA-08 regression completed 3,000 sequential proofs, 60 interleaved decision-tree checks and 50 concurrently submitted proofs. Process RSS was 53 MiB at startup, 223 MiB after warm-up, and 271 MiB at completion. The 48 MiB warm-to-end increase satisfied the harness's threshold of less than 128 MiB. These are three sampled measurements. [Runtime log](../verification/titan/proof-runtime-3000.log)
