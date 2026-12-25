# Round 7 native correctness and limits trial

**Recommendation.** Keep the 256-block and 1,024-instruction trial for independent verification. Observable coverage rose from 92.1% to 94.0% with 54 more matches, zero lost matches and no changes to previously available bodies from the limits. The median per-image cost was 5.32% more wall time and 3.58% more peak memory. Retain the existing timeouts and report caps. Watch larger images in particular, since one image more than doubled in time. The independent libraries remain reserved.

## Eleven-library replay

The final run used `9afd7a4` on `round7/limits`. It compared one function at a time against the original on 44 images across ARM64 and x86-64 at O0 and O2. The two constant controls had left 1,377 of 4,287 builds unobserved. The replay reused those classifications on the same images, checked the originals again and compiled fresh substitutions. Seven workers ran 21,872 executions. A match required a positive call count, identical output and clean exit on all eight runs. No intermittent result, compile failure or wrong output remained in this workload.

| Observable builds | Round 6 | Trial |
|---|---:|---:|
| Matched | 2,680 | 2,734 |
| Wrong | 0 | 0 |
| Unsupported body | 109 | 125 |
| No body | 121 | 51 |
| Total | 2,910 | 2,910 |

All 2,680 previous matches held. All 109 previously unsupported cases stayed unsupported. Of 70 newly admitted observable bodies, 54 matched and 16 contain operations the adapter cannot execute. Those 16 remain unsupported. Across the other images, 20 newly available bodies had no observable result and 17 had no associated workload. See the [44 program rows](native-round7.csv), [exact blocker sets](native-round7-blockers.csv), [individual changes and replay results](native-round7-changes.csv) and [eleven-library reproduction steps](native-round5.md#eleven-library-development-replay). The largest gains were zlib (+21), md4c (+10) and LibTomMath (+7).

## Part A — the second result register

The [original matrix](../../tests/ghidra_compare/ABI_MATRIX.md) went from **786 to 831 matches**, 45 to zero wrong results and nine to nine unsupported builds. All 144 matching modeled records stayed modeled. All 45 wrong modeled aggregate returns now have partial bodies that preserve the second word. The [change ledger](native-round7-results.csv) lists every affected build, instruction evidence and changed field. Of the 45 downgraded builds, three x86-64 callers use rdx directly and 42 functions have no visible direct caller. A hidden final write is enough for a downgrade. Scratch values can cause conservative downgrades. Neither register assignment nor direct consumption establishes an aggregate type.

The baseline is `b115f8d`. The Part A engine at `257865d` and handoff at `6b49c1e` use CLI SHA-256 `cac5bc1aeb9cee251d436ec1d0af70225a2810e02a5ff68513ccb02b46442a11`. The [rule](../../docs/LLIR_SPECIFICATION.md#scalar-returns-and-register-effects) considers all decoded paths to reachable returns. Regression cases include a write killed before return, an unreachable write, narrow aliases, a scratch value already shown, separate returns, a join, a loop, flags, private registers and readers separated by a call. An early candidate mistakenly interpreted the preservation of high bits in MOV DL as use of the old value. The final check requires an actual operand read.

All 60 development and system default exports were byte-identical. No change affected the 70 modeled records. Two previously partial ARM64 LZ4 O2 helpers gained best-effort notes at `0x100003ec0` and `0x100004374`. The six other previously partial changes in the ledger belong to matrix fixtures. These numbers exclude the separate bug hunt with new seeds.

## Part B — scope of the limits

The only CLI changes after Part A are the 256-block and 1,024-instruction semantic budgets and the corresponding diagnostic at `6314437`. CLI SHA-256 is `8f058ee70889190945e6ab53c9ccebf2b50bb52a3179b531fa6868c598bc941c`. The 65,536-instruction image decode budget and 64 MiB report cap stayed fixed.

Across all 112 images there were 11,217 function records in each mode. The main comparison covered complete default and best-effort JSON for 44 development and 16 system images. Of 7,218 function records, 179 changed in 40 images. Every one was over budget before the trial. Exactly 103 became partial, four became modeled and 72 still exceeded a limit and changed only the refusal text. **Zero previously available bodies changed.** Report fields outside function records, function membership and order stayed fixed. All 24 original matrix images were unchanged across the limits trial. The [function ledger](native-round7-changes.csv) links each mode to its [exact changed fields](native-round7-fields.csv). The [image digests](native-round7-exports.csv) include both modes.

### Newly modeled functions

All four are libfort O0 functions. None was observed by the frozen library workload, so all four remain **unverified in the development score**. The supplementary [direct harness](../../tests/ghidra_compare/round7_fort.py) checked each original three times, rejected both constant controls, then substituted a single modeled function for eight runs. Every run compared printed values for integer inputs 0 through 65,535, 65,536 and 1,114,111. These comparisons are separate from the library totals.

| Architecture | Function | Address | Frozen workload | Direct supplement |
|---|---|---|---|---|
| ARM64 | utf8lwrcodepoint | 0x1000008d8 | Unobserved | 8/8 matched |
| ARM64 | utf8uprcodepoint | 0x100003448 | Unobserved | 8/8 matched |
| x86-64 | utf8lwrcodepoint | 0x100000860 | Unobserved | 8/8 matched |
| x86-64 | utf8uprcodepoint | 0x1000029b0 | Unobserved | 8/8 matched |

### Corrections during the trial

Of 121 observable builds without bodies in round 6, 70 gained a body. Forty still exceed a semantic limit. Eleven LZ4 ARM64 O0 entry addresses have no matching function in the decoded report. Among the 70, the first pass produced 48 matches, 16 builds with unsupported operations, five failed replacements and one compile failure. Each of the six problems reproduced in isolation. All were replay-adapter errors at appropriately unverified calls. The integrated repairs matched all six on eight runs each without changing a decompiler record.

| Image and function | Call site | Cause and regression |
|---|---|---|
| Parson ARM64 O0 json_serialize_to_buffer_r | 0x100003530 | Replay read an integer result when the assignment named v0. |
| Parson x86-64 O0 json_serialize_to_buffer_r | 0x100003050 | Same error for xmm0. |
| Parson x86-64 O2 parse_value | 0x1000008b2 | Same error on the strtod result. [Vector tests](../../tests/ghidra_compare/test_simd_result.py) poison the integer bank, exercise both halves and corrupt one result bit for direct and indirect calls. Only a sole SIMD result uses the vector ABI. |
| LibTomMath ARM64 O0 s_mp_exptmod | 0x10000c9a4 | A Darwin stack probe lost the emitted size 6,320 in x9 and the replacement crashed. |
| LibTomMath ARM64 O0 s_mp_exptmod_fast | 0x10000d268 | Same error with size 6,304. The [probe test](../../tests/ghidra_compare/test_stack_probe.py) checks the slot, allocation, argument and live target. The adapter calls the actual probe and captures printed registers. A wrong argument differs, inconsistent sizes refuse, and a wrong target traps. |
| zlib x86-64 O2 deflate | 0x10000389d | The adapter required a printed scale in a three-part indexed operand. The [test](../../tests/ghidra_compare/test_call_operands.py) exercises base plus unscaled index plus displacement, a changed displacement and a disallowed scale. |

The full replay found a regression in the first stack-probe adapter. Five existing ARM64 LibTomMath replacements refused to compile, all at unverified calls. Each refusal reproduced alone. The affected O0 calls were in `s_mp_montgomery_reduce_fast` at `0x10000f78c`, `s_mp_mul_digs_fast` at `0x10000ffc4`, `s_mp_mul_high_digs_fast` at `0x100010674` and `s_mp_sqr_fast` at `0x1000112ec`. The O2 call in `s_mp_sqr_fast` was at `0x10000b06c`. Their results included both integer and vector registers. Commit `9afd7a4` independently checks each bank for gaps and captures every printed result around the same verified live probe. All five matched on eight isolated runs each. A new mixed fixture reproduced the refusal before the fix. It checks for mismatches after corrupting a low lane in v0 or a high lane in v1, and for rejection if v1 is skipped.

### Validation at the boundaries

The [edge test](../../tests/semantic_limits.mjs) builds a function with exactly 256 blocks and 1,024 instructions and checks its SSA. Exceeding either bound by one refuses. The desktop loader and MCP reader accepted 1,024-instruction partial functions with their existing 20- and seven-second engine timeouts. The focused desktop run made 258 switches, with a longest main-thread pause of 5 ms. The MCP tests covered both architectures, initial and final pages, timeouts and revoked access. x86-64 alignment padding has its own symbol to keep the fixture at exactly 1,024 instructions.

A supplemental report-cap run used the [cap test](../../tests/best_effort_cap.py) with 80 functions and 511 repetitions for the larger bodies. Two exports were identical at 67,020,528 bytes. The report kept 35 whole best-effort bodies and omitted five with reasons. SHA-256 prefix was `d45213a5617c`.

### Time and memory

The [measurement script](round7_measure.py) ran the Part A and Part B CLIs serially with alternating order, one process per full best-effort export. Each of the 60 images ran three times on each CLI. The [360 samples](native-round7-timings.csv) include wall time, process CPU time, macOS peak resident bytes, output length and SHA-256. Every digest matched the corresponding export comparison. Each ratio compares the two medians for one image. The median of those ratios differs from dividing medians across images.

| Measure | Part A median across images | Part B median across images | Median per-image change |
|---|---:|---:|---:|
| Wall time | 474.9 ms | 510.7 ms | +5.32% |
| CPU time | 469.7 ms | 505.4 ms | +5.23% |
| Peak RSS | 56.55 MiB | 57.42 MiB | +3.58% |
| JSON size | 6.85 MiB | 6.95 MiB | +3.65% |

- Summing median wall times for the same 60 images gives 33.28 s before and 37.40 s after (+12.36%). The 44 development images alone went from 26.50 s to 29.85 s.
- LZ4 ARM64 O2 had the largest absolute increases, 558.5 to 1,035.0 ms and 74.0 to 95.8 MiB. SDS x86-64 O2 had the largest proportional increases, 235.7 to 487.1 ms and 34.0 to 50.3 MiB.
- LZ4 x86-64 O0 was the slowest and largest image by peak RSS on both builds. Median wall times were 1.777 and 1.786 s, with peak RSS medians of 264.23 and 264.62 MiB. The slowest individual runs were 1.782 and 1.792 s. Absolute peak RSS was 267.61 and 267.20 MiB respectively.
- For reproduction, build the two local tips using the same release configuration. Run `python3 verification/best-effort/round7_measure.py OLD_CLI NEW_CLI PROGRAM...` on the same 44 stripped development images and 16 system slices in the export ledger. File names identify system slices. Parent directory names identify files named `program`. Run separately from the suite and replay workers. These measurements describe only this workload.

### Suite and fuzzing

The complete `scripts/test.sh` run at `7ad18e1` passed, including packaged runtime checks, the proof gate and report limits. The 60-second native ASan and UBSan parser fuzz run accepted 2,787 inputs and rejected 5,725, with zero findings. The separate seven-reader fuzz run also reported zero findings. After the final adapter-only correction at `9afd7a4`, all 27 comparison test scripts and the quick matrix passed again. The full 840-case matrix produced byte-identical result rows, and the complete eleven-library replay above ran on that revision.

## Part C — additional checks

The [additional change ledger](native-round7-extra.csv) compares both export modes at the round 6 baseline and Part A for the 16 new random images and 12 linked Windows fixtures. It lists 47 additional downgrades, all of which had direct evidence of second-result consumption. Twenty were in the original generator's fresh seeds. The other 27 were in the multiple-exit family at O0, comprising 16 ARM64 and 11 x86-64 helpers. Neither Windows fixture status nor Windows code changed. All 28 additional images were unchanged between Parts A and B, including best-effort records.

The [Windows port study](../../docs/WINDOWS_PORT.md) inventories host dependencies and specifies a byte-parity gate before packaging a native Windows CLI. The [linked PE study](../../docs/WINDOWS_ACCURACY.md) compares 12 images with their linker maps. It found 79 of 84 expected starts. Nine scalar leaves matched 2,304 host-side comparisons. The trial CLI repeated the study on macOS. No Windows execution or installation was involved. Two ARM64 PE aggregate models omit x1, outside the Apple ARM64 rule. AMD64 treated two returning imports as non-returning after discarding the provider's name. Ordinal-only starts, forwarders and the documented ABI evidence gaps also remain open.

The [random comparison](round7-random.md#final-trial-replay-at-7ad18e1) covered 192 more programs, 2,968 substitutions and 358 modeled builds. All modeled builds matched. The integrated total was 2,780 matches, 134 unsupported and 54 wrong, with zero compile failures. All wrong results were in partial x86-64 callers at unverified calls. In 36 cases the engine omitted a by-value stack aggregate. In 18 cases the engine missed a forwarded rdx input read after a branch. All 54 reproduced twice in isolation. The reductions show why adding guessed arguments in replay would conceal the errors.
