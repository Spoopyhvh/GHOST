# Native correctness, round 3

Across the seven development libraries, **2,006 of 2,225 observable function builds matched**, up from 1,969. Fourteen former failures and 23 previously blocked builds matched every run. No former match regressed. Six known failures remain. The [independent score](native-coverage.md) is unchanged. SDS and libfixmath were excluded.

## Seven-library replay

| Library | Observable | Compiled and observable before | After | Matches before | After | Failures before | After |
|---|---:|---:|---:|---:|---:|---:|---:|
| cJSON | 404 | 361 | 361 | 361 | 361 | 0 | 0 |
| heatshrink | 94 | 88 | 90 | 88 | 90 | 0 | 0 |
| md4c | 344 | 292 | 306 | 292 | 306 | 0 | 0 |
| LibTomMath | 543 | 510 | 511 | 510 | 511 | 0 | 0 |
| zlib | 491 | 451 | 451 | 451 | 451 | 0 | 0 |
| LZ4 | 101 | 67 | 67 | 47 | 61 | 20 | 6 |
| Parson | 248 | 220 | 226 | 220 | 226 | 0 | 0 |
| **Total** | **2,225** | **1,989** | **2,012** | **1,969** | **2,006** | **20** | **6** |

The [28 program rows](native-round3.csv) count ARM64 and x86-64 at `-O0` and `-O2` separately. Across all 2,894 builds, compiled replacements rose from 2,585 to 2,608. Explicit blockers fell from 139 to 116. The [170 missing bodies](missing-bodies.md) break down into 100 above both limits, 14 above the block limit only, 19 above the instruction limit only and 37 beyond the decoded stream. No limit changed. As in round 2, the workloads never called 512 compiled replacements, and the two constant controls passed undetected on another 84. Neither group contributes to the match count.

The baseline is the [round 2 replay](native-round2.md) at `c7a061c`. The updated run reused the same stripped inputs, workload libraries and per-build observability classifications from the two constant controls. It checked the originals again and freshly compiled all replacements, including unobservable ones. Each replacement ran eight times for 20,864 executions. A match requires a positive call count, a clean exit and byte-identical workload output on every run. This measures agreement on the exercised inputs.

The CLI at `af2ca72` has SHA-256 `7fcae146164a815fd48db7b567a8bd5b1b5ea47dae3502ee895d68ef75e9d0a9`. To reproduce the observable counts, run the [seven-library command](native-round2.md#reproduce-the-observable-counts) with eight repeats at each revision.

The app build, `scripts/sanitize.sh` and `scripts/test.sh` passed. The native sanitizer run reported zero findings in 10,208 executions. The replay tests were also rerun separately after adding the audit and caller-frame mutation checks.

## Reader boundaries and default output

The follow-up at `1717b50` uses CLI SHA-256 `cb13ba445ea781d3870da09de764cb471f73e9c3554ccadcab59d95c6b6edfc5`. There were **zero changes to default output** versus `c7a061c` across all 44 images. All 44 full `--best-effort` reports were byte-identical to the round 3 replay build. The replay adapter was unchanged. The eight-run numbers above come from that earlier build. The follow-up passed `scripts/test.sh`, the sanitizer checks (8,032 executions with zero findings), and a fresh package build with byte checks on the CLI and signature readers, runtime tests and code-signature verification.

A compiled [regression test](../../tests/switch_boundaries.mjs) exposed two paths from candidate switch destinations into signatures. A case-only call provided a spurious argument write. Separately, two case-only loads suggested a pointer layout that propagated to a forwarding caller. The scalar proof and execution paths already rejected the partial function. Proof now checks the status before reading any instruction reachability.

- Direct call records remain visible as references. Signature evidence requires a path from entry using direct branches or fallthrough. The guard's directly reachable default path still qualifies.
- The native `--types` path withholds the entire signature and layout for a partial function with a recovered switch, including evidence for one-hop parameter hints. This conservative rule also withholds independent fields in those functions. The regression sample had 29 partial switch functions across the 44 images. All 29 declined type inference. The plain, readable and best-effort views remain available under their existing limits.
- Both MCP profiles suppress switch-dependent input and return-width claims. The compact summary and search index use new cache keys so previous summaries cannot supply stale evidence.

## ARM64 caller evidence

Fourteen of the [twenty remaining LZ4 failures](arm64-outlines.md) were partial helpers. All fourteen matched on eight runs each. The other six had modeled scalar output. Their records and replacement C stayed byte-identical, and all six still failed.

| Cause in the partial helpers | Builds | What changed |
|---|---:|---|
| Only x0 returned, with all other effects omitted | 2 | Preserve a final comparison in one helper and conditional register results in the other. |
| Final comparisons lost after other effects | 2 | Expose NZCV when a caller consumes the flags. |
| Some register writes missing | 5 | Keep observed outputs live through the return, including values forwarded into the next call. |
| Restores or stack releases on the caller's frame | 4 | Replay the emitted restores. Check the emitted stack delta before applying a constant, aligned release. |
| Stores to caller locals | 1 | Supply the actual frame and stack pointers to the recovered helper. |

The [ARM64 analysis](../../Sources/GhostCore/ArmCallerState.hpp) uses decoded direct references, independent of symbol names. It records the reads of incoming nonstandard integer registers, the final writers of extra results and example reads before a caller overwrite. A direct transfer into a shared restore sequence is recorded separately and stays an unverified jump. A return expression still names x0. The helper and each available call line describe the additional effects as inferred.

For the fourteen helpers, 11 of 50 direct references had printable caller bodies. All 11 showed the evidence. The other 39 fell in callers above the analysis budget. The search covers straight-line leaves up to 128 bytes, up to 32 direct references in a helper summary and 192 traversal steps per caller. It stops at unknown effects and does not assume that a value survives another call. It can follow the input into a directly called function. These observations do not establish a complete calling convention.

The replay adapter compares decoded destinations with actual emitted assignments. It uses the computed values for registers and flags. A mismatch in the SP adjustment traps before changing the host stack. [Mutation tests](../../tests/ghidra_compare/test_arm_outputs.py) corrupt a flag bit, a stack release and stores through SP and X29. All four errors are detected.

## Modeled output audit

The [read-only audit](../../tests/ghidra_compare/audit_modeled.py) found 15 candidates among 54 modeled function builds in the seven libraries, all in ARM64 LZ4 at `-O2`. Of 27 directly called modeled builds, all 27 were straight-line leaves. Thirteen candidates had at least one read before the first branch. For `0x10000415c` and `0x100004334`, the first observable use required following a local branch.

The six known failures are `0x100003e74`, `0x100003fe0`, `0x100004228`, `0x100004294`, `0x10000434c` and `0x1000043a0`. The nine additional static candidates have no new failure assigned to them. The [audit results](modeled-live-outs.json) give the program hashes and all 34 register or flag witnesses, with call, write and read addresses.

For comparison, the ARM64e and x86-64 slices of macOS `cat`, `ls`, `wc`, `head`, `sort`, `awk`, `diff` and `sed` had 12 modeled functions. Six had a known direct caller. None of those six met the criterion. Across all 44 images both the default reports and the 66 serialized modeled function records under `--best-effort` matched `c7a061c` byte for byte.

To repeat the measurement, pass stripped programs and thin utility slices to `python3 tests/ghidra_compare/audit_modeled.py --cli dist/GhostCLI`. It checks scalar register and flag destinations missing at their last write, excludes the primary return, frame, link and stack registers, and follows local caller edges until a use, overwrite, call, unknown instruction or exit. A possible path can be infeasible. Indirect callers, other images and vector outputs are outside this measurement.

## x86-64 dispatch tables

All 25 checked tables now have an explicit **unverified** switch with a default `__jump()`. The 424 slots across them include repeated destinations. The switch uses the actual address computed by the signed table load and addition, so it works when the index register is overwritten. The replay adapter checks that the case addresses match the recorded targets. It traps on a default and retains the emitted case-to-block mapping. A test that redirects one case to the wrong block fails against the original.

The evidence includes a bounded selector, a guard that direct entries cannot bypass, a complete file-backed read-only table and a local block for every target. Only then can data flow exclude arbitrary successors of the jump. The narrower successor set raised confidence for some other statements in 11 of those functions. All dispatch lines remained unverified. Making the table segment writable in temporary copies of the six affected images restored the unresolved jump and the entire baseline function record in all 25 cases. [Additional checks](../../tests/ghidra_compare/test_switch_replay.py) cover broken targets, invalid guards, wrong index width, alternate entries and arithmetic flags.

Twenty-three builds became replayable. Two Parson `json_value_equals` builds still contain unsupported `ucomisd`, `subsd` and `seta` operations.

### Ten direct jumps outside the current function

All ten sites are x86-64 at `-O2` with known destination entries. The tail-call checks still decline them. The table groups the sites by source function.

| Library and source | Jump addresses | Reason |
|---|---|---|
| cJSON `parse_value` | `0x100000c00`, `0x100000de7` | 28 stores with unknown stack offsets |
| LibTomMath `mp_div_d` | `0x100001acc`, `0x100001af7`, `0x100001b5d` | 2 such stores |
| LibTomMath `s_mp_montgomery_reduce_fast` | `0x10000adda` | 34 such stores |
| LibTomMath `s_mp_mul_digs` | `0x10000ae54` | 4 such stores |
| LibTomMath `s_mp_mul_high_digs` | `0x10000b34e` | 4 such stores |
| cJSON `cJSON_AddItemReferenceToObject` | `0x100001e97` | Balanced RSP, no RBP reload on this path |
| cJSON `cJSON_DeleteItemFromArray` | `0x1000027a1` | Balanced RSP, no RBP reload on this path |

For eight jumps the function-wide `returnSlotWritten` check fires because a stack-derived address has an unknown offset. None of the 72 stores was shown to overwrite the return slot. For two jumps the missing frame restore evidence is decisive. No tail-call requirement changed.
