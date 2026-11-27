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

[Whole-process measurements](dist/v81/performance.json) · [Warm MCP calls](dist/v81/mcp-latency.json) · [Guest measurements](dist/v81/guest.json)

## Guest invocation and native graph interaction

Twenty-one paired inputs per ISA used the same owned Mach-O image across both builds. Each comparison checked the return and final fields against independently written integer arithmetic and checked its replay trace. Execution timing includes instruction tracing and register inspection. It excludes compilation, image mapping, process startup, warmup and snapshot restore.

| Guest | 8.0 median / MAD / p95 ms | 8.1 median / MAD / p95 ms | Median paired difference, ms |
|---|---:|---:|---:|
| ARM64, 14 instructions | 5.447 / 0.144 / 6.270 | 5.595 / 0.111 / 6.771 | +0.058 |
| x86-64, 13 instructions | 3.211 / 0.053 / 3.680 | 3.194 / 0.029 / 3.508 | −0.009 |

All 84 timed executions matched. Paired variation exceeded the median changes. Two short guest computations cannot characterize instruction throughput for arbitrary programs. Run `.deps/bin/python -I tests/audit_guest_performance.py --baseline /path/to/built-8.0` with the optional lab and JIT permission. [Raw trial data](dist/v81/guest-performance.json)

Seven alternating paired desktop trials after warmup measured a click through exposure of accessible native content for the _stack_wide fixture. Opening the dependency graph took 1,016.94 ms on 8.0 and 941.01 ms on 8.1 at the median. The measured maxima were 1,309.39 and 1,418.65 ms. Selecting the load and displaying its dependency path took 893.14 and 880.21 ms at the median. These whole-interaction timings include activation, automation and accessibility polling. The ranges overlap. [Desktop benchmark](DESKTOP_AUDIT.md) · [Per-trial observations](dist/v81/desktop/graph-times.json)

## Fresh native application processes

Five paired launches per build used separate temporary registries. A PID-scoped AppKit/accessibility probe recorded application launch completion and the first owned, accessible window. Ten distinct PIDs were matched to their expected bundles and terminated after observation. On 8.0, median launch completion was 123.93 ms and median first-window latency was 349.18 ms (range 342.00–367.30). On the 8.1 candidate these medians were 123.03 and 363.69 ms (range 357.30–381.25 for the window). The observed first-window median was 14.51 ms higher. Normal file caches, window-server scheduling and the five-pair sample leave its cause unresolved. [Startup observations](dist/v81/desktop/startup-times.json) · [Probe](tests/audit_native_startup.swift)
