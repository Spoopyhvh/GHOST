# Operation Titan paired CLI measurements

On macOS 27.2.1 ARM64, two release-build CLIs analyzed identical object bytes with their default budgets. Each invocation started a fresh process and serialized its complete JSON report to a file. The baseline SHA-256 was `ff03e69dc5e8f43d9d14a1810a998c1e6167dcf4393e10302d0ce58e3ad21d5c` and the Titan binary was `ab0cddfd27a5a3dd98b5ab21100f805e9480f0cdff49e3afdb7fc4bbf96da5d6`. Each pair used fixed copies of the executables. Eight runs alternated execution order between versions. The first observation is reported separately. OS disk caches were uncontrolled. The remaining seven runs constitute the warm-filesystem estimate. Other verification work was active on the Mac.

| Object and version | First wall ms | Warm median wall ms | Median per-process peak RSS, MiB | JSON bytes | Modeled functions |
|---|---:|---:|---:|---:|---:|
| zlib deflate, 9.2 | 121.40 | 112.97 | 26.08 | 2,836,831 | 0 / 24 |
| zlib deflate, Titan | 220.10 | 122.74 | 26.02 | 2,975,619 | 0 / 24 |
| Generated scalars, 9.2 | 133.82 | 114.85 | 21.78 | 2,252,100 | 204 / 400 |
| Generated scalars, Titan | 151.52 | 126.00 | 22.31 | 2,453,778 | 224 / 400 |

Compile zlib 1.3.1 `deflate.c` with `clang -arch arm64 -O2 -c`. The resulting object SHA-256 was `2138cf2c21cd6ad290daedf9a28e9fa2d1ec3b773ff7ef1c402e18151204924d`. Both versions reported 4,360 decoded instructions. Generate the other object with the existing `tests/claude_audit/native_differential.py` generator, seed `0x5eed01`, count 400, first function `cf0`, ARM64, -O2 and -fno-stack-protector. Its object SHA-256 was `1c1355be801ec1c12bee73c03b43e6bac26df2b729338c078f6c201eb66799b0`. Both versions reported 2,394 decoded instructions. Modeled function counts here are CLI status counts and can include partial-width returns. For semantic classification use the independent differential campaign.

A parent process measured monotonic time from child launch to exit, collected the child's maximum resident set with `wait4` and checked its exit status. The observed warm medians increased 8.6% on deflate and 9.7% on the generated scalars. Peak RSS varied across runs. The generated output contained 198 assignment lines with expression provenance. Each definition ID, instruction address and width matched the corresponding SSA definition. The timing includes process startup and report writing. Phase timings, GUI responsiveness, hardware cache counters and forced cold-disk comparison remain unmeasured.

## Packaged large-project measurements

The final engine processed 65,536 instructions of the 4.49 MB GHOST UI executable in a median 1.818 seconds with 213.8 MiB peak process RSS. It reported 1,295 functions and emitted a 46.6 MiB snapshot. On the bundled Capstone library the same budget took 1.321 seconds and 154.6 MiB. A first project save of the application took 1.366 seconds, followed by a median cached save of 0.141 seconds. These measurements include process startup and serialization. [Packaged benchmark output](../verification/titan/large-project-performance.json)

A same-input 8,192-instruction save test measured 648 ms then 141 ms median on five repeat saves for 9.2, versus 516 ms then 147 ms for Titan. Host load and filesystem cache state were uncontrolled. This is insufficient to attribute a database speedup.

# Operation Integrity II performance (9.1)

Apple M4, macOS 27.2.1, packaged 9.1 bundle. `tests/claude_audit/benchmark.py`; medians; peak RSS from `/usr/bin/time -l` per command.

| Workload | Result |
|---|---|
| App launch to first window | 0.66 s |
| GhostCLI startup, small Mach-O | 11.5 ms, 9 MiB |
| GHOST executable (3.6 MB), 32,768-instruction budget | 0.88 s, 37 k instructions/s, 699 functions (793/s), 13 modeled, 23 MiB JSON, 119 MiB peak |
| Same, 65,536 budget | 1.72 s, 38 k instructions/s, 1,573 functions, 45 MiB JSON, 213 MiB peak |
| libcapstone (7.3 MB), 65,536 budget | 1.19 s, 55 k instructions/s, 504 functions, 155 MiB peak |
| Lua source, 44 KB / 380 functions | 0.19 s, 128 MiB |
| Lua 5.4 bytecode (small) | 113 ms |
| Project save (analysis + SQLite), 3.6 MB executable | 1.17 s, 237 MiB; cached re-save 0.11 s |
| MCP connect / small queries | 192 ms / p50 0.4–1.9 ms |
| Z3 proofs over MCP | 100 in 4.0 s (9.0: 3.8 s); flat memory (9.0 exhausted the heap after ~240) |
| Proof translation in-process | 2,050 proofs, RSS 228→269 MiB after warm-up |

Observations:

- **Measurement pitfall found while benchmarking.** A 294 KB generated Lua file exceeds the documented 16,384-token source budget and returns `status: unparsed` with exit code 0 in 0.14 s. A benchmark that ignores the status reports a fast rejection as throughput. The 9.1 benchmark asserts the status.
- The 9.0 proof timings were not representative of sustained use: the server failed after a few hundred proofs (CA-02/CA-08).
- The JSON report is the dominant cost (45 MiB for 65,536 instructions); see `CODEX_OPTIMIZATION_OPPORTUNITIES.md`.
- No optimization was made in 9.1 beyond the solver runtime repair.

# Operation Ascension paired performance

Both checkout builds used an Apple M4 with macOS 27.2.1. The benchmark alternated fresh processes across the same fixture. One warmup preceded eleven measured trials for each engine. Wall time includes launch, analysis and serialization. Darwin wait4 measures direct-child RSS. System page caches and concurrent activity were uncontrolled.

| Operation | 8.1 median / MAD / p95 ms | 9.0 median / MAD / p95 ms | Median direct-child MiB, 8.1 / 9.0 |
|---|---:|---:|---:|
| native 4 functions | 9.53 / 0.25 / 10.25 | 9.47 / 0.24 / 10.21 | 8.64 / 8.64 |
| native 64 functions | 24.19 / 1.33 / 28.04 | 23.96 / 0.53 / 27.78 | 10.92 / 10.89 |
| native 256 functions | 77.55 / 6.20 / 96.15 | 75.80 / 7.91 / 85.95 | 15.00 / 15.11 |
| lua source | 122.98 / 3.00 / 144.39 | 119.24 / 8.25 / 139.88 | 60.83 / 60.88 |
| z3 memory | 370.95 / 7.63 / 424.16 | 367.16 / 3.20 / 430.98 | 194.31 / 194.47 |
| repeat private save 64 | 72.00 / 2.62 / 79.28 | 71.51 / 2.14 / 76.69 | 59.95 / 59.84 |
| library query | 72.28 / 2.93 / 81.47 | 69.61 / 1.28 / 73.96 | 59.25 / 59.11 |

These whole-process measurements cannot isolate startup, disassembly or CFG layout. At eleven samples the reported p95 is the largest observation. The observed native differences are within trial variability. No speedup claim is derived from this table. [Recorded samples](../dist/v90/paired-performance.json)

The same four-block CFG returned over a persistent stdio session in a median of 0.897 ms on 8.1 and 0.931 ms on 9.0 across 41 paired requests. In a separate 15-pair test, six established reads took a median of 2.952 ms to retrieve matching fixture fields. One opt-in function context call took 0.838 ms. These measurements apply to local SDK calls and one fixture. [CFG latency](../dist/v90/paired-mcp.json) · [Compound read timings](../dist/v90/permissions/context-latency.json)

Guest timing used the same arithmetic Mach-O input bytes per architecture in both builds. It measured execution, instrumentation and register collection with warm guest state. Building, mapping, startup and restoration were excluded. The archived paired data records fixture digests and points used. The new guest contract separately measures correctness over six distinct machine images. [Paired guest timing](../dist/v90/execution/paired-guest.json) · [Guest verification](EXECUTION_VERIFICATION.md)

Native startup and accessibility timings isolate an observation from each launched process on one desktop. A window-ready measurement includes AppKit and accessibility scheduling. Agent context, cold disk I/O, independent pass timings, Z3 replay for large reports and rendering at workstation scale still require a representative corpus. Read [Desktop verification](DESKTOP_ASCENSION.md) for the desktop measurements.

# Paired performance audit

An Apple M4 running macOS 27.2.1 built and ran both checkouts. The native inputs are compiler-generated objects containing 4, 64 or 256 owned functions. Each pair alternates run order. One warmup precedes 11 measured fresh processes per build. Wall time includes dispatch, binary loading, analysis and output serialization. Peak RSS uses Darwin wait4 for the direct child. Shared OS caches and machine load were uncontrolled. Nearest-rank p95 at this sample size is the largest observation.

| Operation | 8.0 median / MAD / p95 ms | Candidate median / MAD / p95 ms | Median direct-child MiB, old / new |
|---|---:|---:|---:|
| native 4 functions | 10.09 / 0.20 / 10.70 | 10.15 / 0.42 / 10.91 | 8.66 / 8.59 |
| native 64 functions | 21.64 / 0.69 / 23.26 | 22.27 / 0.69 / 24.47 | 10.92 / 10.84 |
| native 256 functions | 64.69 / 0.91 / 67.81 | 66.60 / 1.26 / 69.18 | 14.92 / 15.00 |
| lua source | 86.74 / 2.71 / 91.17 | 89.25 / 2.02 / 92.14 | 60.03 / 60.12 |
| z3 memory | 317.20 / 6.05 / 349.82 | 317.35 / 15.56 / 348.97 | 193.72 / 193.44 |
| repeat private save 64 | 69.33 / 1.22 / 76.28 | 71.45 / 3.18 / 74.97 | 59.88 / 59.92 |
| library query | 67.28 / 2.26 / 70.29 | 68.02 / 1.73 / 70.52 | 59.14 / 59.19 |


A separate warm SDK experiment kept both stdio sessions alive and requested the same four-block CFG 41 times in alternating order. Median and p95 were 0.783 and 1.268 ms on 8.0 and 0.799 and 1.358 ms on the candidate. These timings include protocol and registry access. They do not isolate graph construction.

Repeat saves of a 4 MiB file rose from 67.73 to 69.91 ms median across 15 pairs. The validated fast path now reads and compares the stored source bytes. The same operation on 512 bytes was 61.43 and 61.33 ms. These measurements support retaining the integrity check. The paired fixture benchmarks measure an intermediate 8.1 candidate. Re-run when comparing final packaging or a different release. [Detailed save timings](STORAGE_AUDIT.md)

The verification archive also records per-ISA guest calculation timing and whole-process measurements for the independent native holdout. Guest fixture compilation and planning have separate fields. A single timing per ISA and optimization level is inadequate for a performance regression claim. Individual graph layout and display timing, isolated pass throughput and cold disk I/O remain unmeasured. A launch-survival check gives no first-frame latency. No benchmark here supports a general speedup claim.

Run from an Apple Silicon checkout with both releases built.

```sh
python3 tests/audit_performance.py /path/to/built-8.0 .
node tests/audit_mcp_latency.mjs /path/to/built-8.0 .
node tests/audit_store_bench.mjs /path/to/built-8.0 .
```

[Whole-process measurements](../dist/v81/performance.json) · [Warm MCP calls](../dist/v81/mcp-latency.json) · [Guest measurements](../dist/v81/guest.json)

## Guest invocation and native graph interaction

Twenty-one paired inputs per ISA used the same owned Mach-O image across both builds. Each comparison checked the return and final fields against independently written integer arithmetic and checked its replay trace. Execution timing includes instruction tracing and register inspection. It excludes compilation, image mapping, process startup, warmup and snapshot restore.

| Guest | 8.0 median / MAD / p95 ms | 8.1 median / MAD / p95 ms | Median paired difference, ms |
|---|---:|---:|---:|
| ARM64, 14 instructions | 5.447 / 0.144 / 6.270 | 5.595 / 0.111 / 6.771 | +0.058 |
| x86-64, 13 instructions | 3.211 / 0.053 / 3.680 | 3.194 / 0.029 / 3.508 | −0.009 |

All 84 timed executions matched. Paired variation exceeded the median changes. Two short guest computations cannot characterize instruction throughput for arbitrary programs. Run `.deps/bin/python -I tests/audit_guest_performance.py --baseline /path/to/built-8.0` with the optional lab and JIT permission. [Raw trial data](../dist/v81/guest-performance.json)

Seven alternating paired desktop trials after warmup measured a click through exposure of accessible native content for the _stack_wide fixture. Opening the dependency graph took 1,016.94 ms on 8.0 and 941.01 ms on 8.1 at the median. The measured maxima were 1,309.39 and 1,418.65 ms. Selecting the load and displaying its dependency path took 893.14 and 880.21 ms at the median. These whole-interaction timings include activation, automation and accessibility polling. The ranges overlap. [Desktop benchmark](DESKTOP_AUDIT.md) · [Per-trial observations](../dist/v81/desktop/graph-times.json)

## Fresh native application processes

Five paired launches per build used separate temporary registries. A PID-scoped AppKit/accessibility probe recorded application launch completion and the first owned, accessible window. Ten distinct PIDs were matched to their expected bundles and terminated after observation. On 8.0, median launch completion was 123.93 ms and median first-window latency was 349.18 ms (range 342.00–367.30). On the 8.1 candidate these medians were 123.03 and 363.69 ms (range 357.30–381.25 for the window). The observed first-window median was 14.51 ms higher. Normal file caches, window-server scheduling and the five-pair sample leave its cause unresolved. [Startup observations](../dist/v81/desktop/startup-times.json) · [Probe](../tests/audit_native_startup.swift)

## Native function selection

Studio now prepares numeric function ranges whenever it loads or refreshes a report. Ordered, disjoint ranges support binary search. With overlapping or unsorted ranges, the lookup uses the original last-containing-function rule over the numeric ranges in report order. Malformed, empty, and reversed ranges match no address. The existing binary lookup for decoded instructions remains in use.

A release build of GHOST's own GhostUI executable supplied Mach-O UUID `1e72d0ce-9e91-3929-86c3-536244d9403c`. GhostCLI decoded it with a 16,384-instruction budget, producing 344 function entries. An optimized Swift test ran 4,096 selections, deterministically distributed across those instructions, through the previous linear implementation and the production index. Both returned identical indices for all queries. A separate 655 comparisons covered unsorted, duplicate, overlapping, malformed and half-open boundary cases, including addresses near UInt64.max.

| Operation | Elapsed milliseconds |
| --- | ---: |
| Construct numeric range index once | 0.151 |
| Select containing function 4,096 times by reverse linear scan | 116.495 |
| Select containing function 4,096 times with index | 0.143 |

These are in-memory lookup timings from one paired run. They exclude rendering, object-file decoding, SwiftUI redraws, and project-store I/O. The workload uses a bounded portion of the executable. [Test and build instructions](../tests/titan_function_navigation.swift) · [Machine output](../verification/titan/function-navigation.json)
