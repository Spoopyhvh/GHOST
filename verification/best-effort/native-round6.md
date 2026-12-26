# Native correctness, round 6

## Approval needed for 45 modeled aggregate returns

The engine omits the second word of 9–16 byte integer aggregates in 45 optimized builds. Each exported `return x0;` or `return rax;` gives the correct low word, but the modeled function drops the computation of x1 or rdx. The harness observes the returned bytes, including the high word. All 45 still give different output on two isolated repeats. No modeled record or existing expectation was changed.

| O1, O2 and Os | Functions | Wrong builds |
|---|---|---:|
| ARM64 | `bytes_9` through `bytes_14`, `bytes_16` | 21 |
| x86-64 | `bytes_9` through `bytes_16` | 24 |

For example, `bytes_16(a,b)` returns two words, `a ^ (b << 1)` and `b + 3*a`. The ARM64 O2 function at `0x100000aa8` writes the second word at `0x100000ab0`. The x86-64 O2 function at `0x100000d00` writes it at `0x100000d0f`. Neither calculation appears in the modeled statements.

There are two distinct decisions.

1. For the three x86-64 `bytes_15` builds, extend the ARM64 direct-caller check to System V x86-64. In O2 the callee writes rdx at `0x100000cef`, the caller calls it at `0x100000d24` and reads rdx at `0x100000d2c` before rewriting it. Mark an incomplete scalar model partial and keep the register effects. The corresponding optimized ARM64 builds already use this protection.
2. The other 42 builds have no direct caller in the analyzed image. The workload lives in a separate dynamic library. Preserve a defined outgoing x1 or rdx as a **possible** second word in a separate register effect, without asserting a second source-level result. Require independent evidence before assigning an aggregate type. Applying this rule to every scratch-register write could affect many scalar functions. Measure that impact before adopting a policy.

## Substitution results

The [matrix](../../tests/ghidra_compare/ABI_MATRIX.md) uses one substituted function at a time, both architectures and four optimization levels. All originals agreed across levels on each architecture. The earlier 88 cases are included in both totals. The other 752 cases used the new workloads against both the old and new implementations. The [case ledger](native-round6-cases.csv) records every initial mismatch and compile failure with its original address, return or call site, label, cause and final result. A modeled function without per-line confidence uses the function label in that column.

| Group | Builds | Matched before | Wrong before | Compile failures before | Matched after | Wrong after | Unsupported both |
|---|---:|---:|---:|---:|---:|---:|---:|
| Original 11 functions | 88 | 88 | 0 | 0 | 88 | 0 | 0 |
| Added 56 functions | 448 | 353 | 92 | 3 | 403 | 45 | 0 |
| 24 seeds and 14 helpers | 304 | 269 | 18 | 8 | 295 | 0 | 9 |
| **Total** | **840** | **710** | **110** | **11** | **786** | **45** | **9** |

All 110 initial wrong results reproduced on two individual repeats. All 11 compile errors reproduced separately. Of the 831 final compiled replacements, 786 matched. The full command intentionally exits nonzero until the 45 modeled cases are addressed. Unsupported operations still block six x86-64 copies using PSHUFB and three vectorized recursive helpers for seed 6018. No unknown operation was substituted with a constant.

### Corrected wrong results

| Owner | Builds | Evidence and correction |
|---|---:|---|
| Engine | 12 | System V callers of a by-value aggregate had free integer registers. Retain intact stack stores as possible arguments when the direct callee uses the first slot. |
| Engine | 8 | Apple ARM64 skipped the halfword at sp + 2 after a byte at sp. Follow a naturally aligned narrow store across padding. |
| Engine | 2 | A stored variadic argument of checked snprintf looked like a local object. Keep it as possible for a recognized format import with a full System V integer bank. |
| Adapter | 32 | Sixteen wide products and sixteen O0 aggregate returns explicitly computed both words. Publish the second assignment when it reaches the scalar return without a control-flow or call barrier. |
| Adapter | 8 | Local calls printed both results but replay discarded the second. Capture both physical words when the caller consumes the pair. |
| Adapter | 3 | For `send_after7`, passing a 16-byte copy as one integer inserted alignment padding at rsp + 8. Pass two adjacent words at the printed location. |

The 22 engine omissions and 11 adapter call errors were on unverified calls, an appropriate label. The 32 partial functions had valid modeled arithmetic and scalar returns, with the high assignment present. The lost register was a replay error. The 45 unresolved cases differ because their high computation is absent from the engine output itself.

The 11 compilation repairs were also on unverified call lines. Nine x86-64 table calls needed the printed base, scaled index and displacement. Two ARM64 calls needed v0 preserved alongside an evidenced x8 result pointer. Ambiguous indirect results still refuse compilation.

The quick suite matched all 26 cases and detected eight wrong-output controls in 26.68 seconds on the test host. It covers each corrected cause without changing the full run's failure reporting. Seed 6009 also matched when rebuilt and replayed by itself on ARM64 O2.

## Verification scope

The baseline is `c134941`. The tested engine, adapter and fixtures are at `1fb50e1`. The CLI SHA-256 is `eb83ea7d13044910cf500085a0f9c1d4e27f2eeacd8aa10d5ef0a42a2811cedf`. Complete default exports matched byte for byte on 44 development images and 16 system images. The separate best-effort comparison found all 70 serialized modeled records unchanged. No production budget changed. libcsv and btree.c stayed reserved.

## Eleven-library replay

All 2,680 compiled replacements matched on all eight runs, unchanged from round 5. Of 4,287 function builds, 1,377 were unobservable under the earlier controls. Of the remaining 2,910, 109 contained unsupported operations and 121 lacked bodies. There were zero failed or intermittent results.

The [44 program rows](native-round6.csv) give the before and after counts by image. The replay reused the [round 5 images and control classifications](native-round5.md#eleven-library-development-replay), rechecked each original, compiled fresh replacements and required a positive call count, a clean exit and identical output for all 21,440 executions. Six workers ran the replay. The 15 changed replacement sources comprised 13 with secondary register publication and two with local pair capture. These changes concern the replay C code. The default exports were unchanged.

The packaged CLI copies matched the tested binary. The app build and `scripts/sanitize.sh` passed.
