# Native correctness, round 4

**2,275 of 2,505 observable development builds matched (90.8%)**, up from 2,238 (89.3%). All 14 previous failures matched, 23 newly supported replacements matched, and all 2,238 previous matches held. No compiled replacement failed or varied across runs. There are still 117 unsupported builds and 113 without a body.

The [independent SDS and libfixmath score](round4-score.md) remains 228/280. The two libraries became development inputs after that score. Agreement on these workloads does not establish general correctness.

## Development replay

| Library | Observable | Compiled before | Matches before | Compiled and matched after | Unsupported after | No body |
|---|---:|---:|---:|---:|---:|---:|
| cJSON | 404 | 361 | 361 | 361 | 40 | 3 |
| heatshrink | 94 | 90 | 90 | 90 | 2 | 2 |
| md4c | 344 | 306 | 306 | 306 | 13 | 25 |
| LibTomMath | 543 | 511 | 511 | 513 | 23 | 7 |
| zlib | 491 | 451 | 451 | 451 | 7 | 33 |
| LZ4 | 101 | 67 | 65 | 67 | 4 | 30 |
| Parson | 248 | 226 | 226 | 226 | 13 | 9 |
| SDS | 144 | 114 | 112 | 131 | 9 | 4 |
| libfixmath | 136 | 126 | 116 | 130 | 6 | 0 |
| **Total** | **2,505** | **2,252** | **2,238** | **2,275** | **117** | **113** |

The [36 program rows](native-round4.csv) count ARM64 and x86-64 separately at O0 and O2. The baseline is the seven-library [round 3 replay](native-round3.md) with the changed LZ4 ARM64 O2 image rerun at `1fe1595`, plus the two new libraries reproduced at that same revision. The baseline CLI SHA-256 was `24f803cb5ea52f950d175c63c1e45a0243eeb50632ed9add93c4d9af57a94eef`.

The engine and adapter at `52739ce` used CLI SHA-256 `66bc65b29ff36de0942e200bcf3225f398e55373e7d02cf481d9764ef1392c0e`. All nine libraries reused the original images, harnesses and observability classifications from two constant controls. Of 3,222 function builds, 717 were unobserved. We rechecked each original program, freshly compiled each eligible observable replacement and ran it eight times, for 18,200 replacement executions. A match required a positive call count, successful exit and identical output on every run. Five replay workers ran concurrently.

The suite then flagged a compiler intrinsic on an inferred line. The label correction at `cc2d502` marks CLZ builtins and their dependent values unverified. The final CLI SHA-256 is `94a899adc2bb0f1a24596707f8bfe2112e5af1f90c78dd3d625278bd4adfa6d9`. We regenerated every replacement with this CLI. The SHA-256 of each of the 2,275 C sources matched the replayed source, and all 117 unsupported and 113 missing classifications held. We also reran the four newly supported CLZ replacements eight times each with the corrected CLI. All 32 matched.

To reproduce, use the [development replay command](native-round2.md#reproduce-the-observable-counts) at the revision under test. Import `round2_preflight` and append `**round2_preflight.SOURCES` to the dictionary of sources after `**replay.FRESH`. Use eight repeats. This recomputes the controls. Do not include the [new original-only inputs](../../tests/ghidra_compare/ROUND4_PREFLIGHT.md).

## Coverage by builds unlocked

The [ranked blocker sets](native-round4-blockers.csv) count each observable unsupported build once. The column `new_matches_from_before` counts matches gained from each original set. A build can change blocker sets without becoming testable. The [new matches](native-round4-unlocked.csv) list all 23 addresses and their previous blockers.

1. **14 builds unlocked by checked switches.** Before the changes, 63 builds contained an unresolved jump, 40 on x86-64. Twelve had a jump alone. The largest combined group had 19 with ADD flags, an indirect jump and undecoded bytes. Guarded switches unlocked 11 of these, two with additional copy and shift flags, and one with a jump and undecoded bytes. All 14 were SDS x86-64 O2. This image rose from 9 to 23 matches out of 31, with five unsupported and three missing bodies.
2. **Six bit-count builds.** Four ARM64 CLZ builds and two x86-64 BSR builds now match. CLZ returns the operand width for zero. Register BSR is limited to a following XOR that overwrites the flags. Zero traps because the destination would be undefined.
3. **Three lane-store builds.** SDS ARM64 O2 now copies exactly the low lane before adding the register increment to the address. Other lane shapes stay unsupported.

Unresolved jumps remain in 48 builds, 13 as the only explicit blocker. In particular, the new switch rule does not resolve arbitrary tail jumps or accept unbounded indices. Four builds have only `__low64`, which records the partially preserved SIMD bank across a call. The upper half has no guaranteed value. The expectation in `tests/best_effort_calls.py` remains unchanged. Real floating-point arithmetic and higher limits were excluded.

## Failure review

**No modeled line was found to be wrong.** Nine failures in modeled functions came from the adapter. The three engine faults in the frozen score affected calls already labeled unverified. The two outstanding LZ4 helpers were partial, and their extra state was inferred.

All 12 failures from the [independent score](round4-score.md) and both LZ4 failures reproduced separately from the full run, three times each. The table uses addresses in the stripped images. Each row lists all affected builds.

| Library and build | Functions and addresses | Fault and correction |
|---|---|---|
| libfixmath ARM64 O0 | fix16_add `0x100000568`, fix16_sub `0x1000005e0`, fix_abs `0x100000b0c` and `0x100001784` | Adapter. Feed w0–w7 from the low words of x0–x7. |
| libfixmath x86-64 O0 | fix16_add `0x100000580`, fix16_sub `0x1000005e0`, fix_abs `0x1000009c0` and `0x100001340` | Adapter. Preserve ABI positions when projecting edi, esi, edx, ecx, r8d and r9d. |
| libfixmath ARM64 O2 | fix16_sub `0x10000057c` | Adapter. Same low-word issue. The nine replacements had been receiving placeholder values. |
| libfixmath ARM64 O2 | fix16_log `0x100000a54` | Engine. Multiply and divide calls dropped x0 where a loop merged the entry argument with a preceding result. |
| SDS ARM64 O2 | sdscpylen `0x100001208` | Engine. The memcpy destination was lost at the same kind of merge. Both fixes show a possible argument. |
| SDS ARM64 O2 | sdscatrepr `0x10000257c` | Engine. A variadic call lost the first stack argument when paths stored different values. Require a full slot on every incoming path and callee evidence. Report all store sites and read the slot at the call. |
| LZ4 ARM64 O2 | `0x100004294` | Adapter. The first CMP feeds CSEL, then a separate CMP publishes flags. Require the adjacent select to use both printed operands and validate the final producer independently. |
| LZ4 ARM64 O2 | `0x10000434c` | Engine and adapter. Visiting an outer forward exit first reaches the x11 read at `0x10000b230` from the write at `0x100004354`. Replay must also restore outputs when all inputs are ordinary arguments. |

The best-effort caller walk still visits at most 192 instructions. Prioritizing every forward edge lost x12 and x13 in another helper, so the walk prioritizes a forward edge only when there is no pending alternative. The modeled-status traversal is unchanged. Replay refuses incomplete inferred leaf outputs. Mutation tests substitute the wrong word argument, reverse the select, change the outgoing flags and remove the select operands.

## Default output

Across the 36 development images and 16 system utility images, 47 complete default exports were byte-identical to `1fe1595`. All [33 changed records](native-round4-default.csv) had additional switch evidence. The CSV lists the address, old and new status, switch counts and every changed field. There were 24 partial and nine over-budget records. No status changed.

| x86-64 image | Changed functions | Additional tables |
|---|---:|---:|
| SDS O2 | 20 | 57 |
| cJSON O2 | 1 | 1 |
| awk | 10 | 12 |
| sed | 1 | 1 |
| sort | 1 | 1 |

A table can supply candidate graph edges without qualifying for replay. Best-effort switches remain unverified. Every reachable indirect dispatch must pass the guard, storage and destination checks, including checks for paths from one table into the middle of another guard. Replay traps on an unexpected address. Tests exercise a wrong return, a cross-table bypass, an incomplete table, a narrow selector copied from the wrong register and a writable mapping.

All 67 modeled function records in the corresponding 52 best-effort exports were byte-identical to the baseline.
