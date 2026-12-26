# Scratch measurements of the native semantic limits

Doubling the instruction limit alone admitted 18 more bodies, all of which compiled. Doubling the block limit alone admitted 16, of which eight compiled. Doubling both admitted **70 bodies and 53 compilable replacements**. The current limits remain unchanged. The measurements use `bea0238`, before the round 5 correctness changes.

| Blocks / instructions | More bodies | Explicit blockers | Compiled | Compile errors | Still over budget | Beyond decode |
|---|---:|---:|---:|---:|---:|---:|
| 128 / 512 | 0 | 0 | 0 | 0 | 110 | 11 |
| 256 / 512 | 16 | 8 | 8 | 0 | 94 | 11 |
| 128 / 1,024 | 18 | 0 | 18 | 0 | 92 | 11 |
| 256 / 1,024 | 70 | 16 | 53 | 1 | 40 | 11 |

Of the 121 missing observable builds, 16 exceeded only the block limit, 18 only the instruction limit and 76 both limits. Eleven LZ4 ARM64 O0 starts fell beyond the end of the decoded stream. The sample comprises [113 from the nine earlier libraries](native-round4.md) and [eight from libfort](round5-score.md). Of libfort's eight, doubling both limits admitted five bodies. Four compiled, one retained unsupported vector operations and three remained over budget.

Raising both limits together yielded another 27 compilable replacements beyond the combined gains of the two individual changes. Eleven of the 16 newly admitted bodies with explicit blockers contain unresolved jumps. The one compile error is zlib's x86-64 O2 `deflate` at `0x100002d00`. The adapter left an indexed `__call_indirect(rax, rcx, 8)` expression in the C source. Clang rejected it again in isolation. All 1,935 previously observable bodies in these 28 images remained present with the same explicit blocker sets.

## Cost on the affected images

Each timing entry covers a complete pass over the 28 programs. Wall and CPU values are the medians of three pass totals, with percentage changes from the baseline. The RSS columns summarize the peak resident memory of 84 individual exports per configuration. JSON size is the sum of serialized bytes for one pass. Memory and output use MiB.

| Blocks / instructions | Wall seconds | Wall range | CPU seconds | Median peak RSS | Highest RSS | JSON size |
|---|---:|---:|---:|---:|---:|---:|
| 128 / 512 | 21.68 | 21.57–22.32 | 21.37 | 78.5 | 262.6 | 340.0 |
| 256 / 512 | 22.04 (+1.7%) | 21.86–22.22 | 21.85 (+2.2%) | 79.8 | 267.5 | 345.1 |
| 128 / 1,024 | 22.16 (+2.2%) | 22.01–22.38 | 21.87 (+2.3%) | 78.8 | 264.8 | 346.6 |
| 256 / 1,024 | 24.73 (+14.1%) | 24.64–25.06 | 24.53 (+14.8%) | 91.2 | 264.9 | 372.8 |

The two individual changes had overlapping wall-time ranges with the baseline. Doubling both added 3.05 seconds to the median pass and 12.7 MiB to the median per-process peak. The largest single RSS values all came from LZ4 x86-64 O0, which varied considerably between passes. Fifteen of the 18 newly compilable builds from the instruction-only change came from zlib, so its benefit depends on the workload.

## What the measurements cover

The [function inventory](round5-limits.csv) names every previously missing observable build, its address, block and instruction counts, and the outcome for each configuration. The column headings give the block and instruction limits. A cell containing an intrinsic list has a body with explicit blockers. A `compiled` cell means the unchanged adapter accepted the body and Clang linked a replacement. No replacement was run, so none of these builds counts as a new match.

The [timing data](round5-limits.timings.csv) cover 28 complete program exports per configuration, each repeated three times. Every process used the same stripped program as its counterparts. Whole-program timings include costs for all functions in those images, including unobserved ones. They do not estimate the marginal cost of a single function or the total cost for all 44 images.

## Reproduction

1. Use the development builds at `bea0238` on Apple Silicon with the pinned archives and the same build flags as the [native replay](../../tests/ghidra_compare/FRESH_NATIVE.md). Use [prepare()](../../tests/ghidra_compare/round4_preflight.py) for libfort. Select the programs and addresses in the inventory. The selection is fixed before trying the wider limits. Exclude builds missed by both constant controls.
2. In a separate source copy of `bea0238`, use the release configuration in [scripts/core.sh](../../scripts/core.sh) with one build job. The four scratch variants differ only in the value of `blockLimit` in [Flow.hpp](../../Sources/GhostCore/Flow.hpp), the `end - first` check in [Semantics.mm](../../Sources/GhostCore/Semantics.mm), and the corresponding diagnostic. The flow bitset uses the block limit as part of its size. Keep the 65,536-instruction image decode limit and 64 MiB report cap unchanged. The baseline CLI reproduced the original SHA-256 of `94a899adc2bb0f1a24596707f8bfe2112e5af1f90c78dd3d625278bd4adfa6d9`.
3. Run each scratch CLI as `GhostCLI program auto 0 65536 --best-effort` with standard output sent to a regular file. Process the program names in sorted order on each pass. Rotate the starting configuration by the zero-based program index plus the zero-based pass index, modulo four, in table order. Use a fresh process for every export. Time process launch through exit with `perf_counter_ns`. Measure each process's user plus system CPU time and peak resident bytes with macOS `wait4`. Exclude JSON parsing, hashing, classification and compilation from the timing. Require matching SHA-256 values for all three exports of a given program and configuration.
4. Apply `Ghost.lines`, `Ghost.unknown` and `Ghost.sources` from the unmodified `bea0238` [comparison helper](../../tests/ghidra_compare/compare.py). Assemble the native entry shim, then compile and link each newly eligible replacement using the architecture and flags in `attempt`. Stop before execution. Check previously observable bodies in these images for any new omission or change of explicit blockers.

Measurements used an Apple M4 running macOS 27.2.1. The CLI invocations were serial. Other work was running on the machine, so small elapsed-time differences should be treated as noise.
