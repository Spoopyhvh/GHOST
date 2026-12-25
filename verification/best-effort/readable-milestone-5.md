# Milestone 5 · Readable pseudocode on four held-out libraries

The readable view produced **54.5% fewer lines** and **90.8% fewer goto statements** than the original best-effort bodies. Across 1,682 paired bodies, no observed trace diverged. Both versions finished 494,831 of 504,600 paired runs (98.1%). The other 9,769 pairs agreed only up to the execution limit.

This measures whether shortening the output changes what GHOST already recovered. A mistake shared by both versions will pass. The [nine wrong results in the earlier native comparison](../../tests/ghidra_compare/README.md) remain unexplained.

| Library | Listed | Paired | Runs | Both finished | Lines before | Lines after | Gotos before | Gotos after |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cJSON 1.7.19 | 458 | 452 | 135,600 | 134,606 | 34,328 | 16,421 | 5,577 | 485 |
| heatshrink 0.4.1 | 136 | 134 | 40,200 | 39,758 | 8,008 | 3,588 | 885 | 108 |
| md4c 0.5.2 | 443 | 418 | 125,400 | 123,058 | 62,416 | 25,415 | 10,980 | 1,058 |
| LibTomMath 1.3.0 | 690 | 678 | 203,400 | 197,409 | 88,322 | 42,495 | 13,189 | 1,159 |
| **All builds** | 1,727 | 1,682 | 504,600 | 494,831 | 193,074 | 87,919 | 30,631 | 2,810 |

Counts include each architecture and optimization level separately. Of the 1,727 function entries in the stripped programs, 45 had no available best-effort body. Every eligible body compiled and ran. The original-side instrumentation reached 103,841 of 144,550 counted statements (71.8%). No report hit the instruction budget. All evidence and source-link checks passed. [Per-build totals](readable-milestone-5.jsonl) contain no individual function results.

## What was run

- The [coordination protocol](../../docs/COORDINATION.md) reserved these libraries for one aggregate evaluation of the readable pass. Previous backend comparisons used them. Use fresh libraries for the next independent evaluation.
- The engine from `main` at `e084a16` and [measurement runner](../../tests/readable_measurement.py) frozen at `aaa5c31` ran on Apple M4, macOS 27.2.1, Apple Clang 21.0.0 and Python 3.9.6. The engine matched the bundled CLI byte for byte.
- The [comparison builder](../../tests/ghidra_compare/compare.py) verified the pinned archives and produced stripped ARM64 and x86-64 programs with function starts, at `-O0` and `-O2`. Both sides of each pseudocode comparison ran as host C++ with `-O0 -fwrapv`. Neither side executed the original library.
- GHOST analyzed each program at a 65,536-instruction budget. For every available body, the runner requested `--readable` once, checked the unchanged underlying body against the full best-effort report and applied [readable.check](../../tests/readable.py). This includes line provenance, confidence, hidden-line reasons and control flow. The separate Typed view was outside this measurement.
- The [execution harness](../../tests/readable_execution.py) supplied 300 deterministic input pairs per body. It recorded returns, memory accesses and stand-ins for calls or unknown operations. A trace exceeding 20,000 recorded values or 3,000 loop/jump ticks stops early. A shorter trace must agree throughout its prefix and must have hit a limit.
- Before the held-out run, the runner reproduced the ARM64 `-O2` zlib result of 132 bodies and 39,600 pairs. A synthetic control distinguished a match, an intentional divergence and a compiler rejection.

## Reading the results

The JSON Lines file contains one row per build. `eligible` counts available best-effort bodies, `views` counts intact readable responses, and `matched` counts bodies with no divergence across all tested inputs. `ended` counts pairs finishing on both sides. `reached` and `statements` use the execution harness's coverage convention, which omits declarations, labels, folded saves, unreached markers and closing lines. Missing error counters mean zero.

The measurement is deliberately outside the regular test suite. For a new corpus, pass a new output path followed by the stripped program paths to `python3 tests/readable_measurement.py`. Give each build a unique parent directory. The runner refuses to overwrite a result and returns a nonzero exit code for a mismatch or harness failure.
