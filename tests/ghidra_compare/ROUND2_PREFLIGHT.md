# Round 2 native holdout preparation

Reserve these inputs for a future independent evaluation. This opt-in preflight builds and runs only the original libraries. It has no scoring mode, decompiler invocation, replacement runs or coverage instrumentation. Keep the libraries out of development tests and avoid inspecting individual results until the evaluation is complete.

| Library | Pinned revision | Workload |
|---|---|---|
| [SDS](https://github.com/antirez/sds/tree/5347739b1581fcba74fd5cab1fc21d2aef317d71), BSD 2-Clause | `5347739b1581fcba74fd5cab1fc21d2aef317d71` | Binary strings with embedded zeros, 14 lengths spanning header transitions, growth and shrinkage, slicing, quoted arguments, joining, mapping, integer and variadic formatting |
| [libfixmath](https://github.com/PetteriAimonen/libfixmath/tree/d308e466e1a09118d03f677c52e5fbf402f6fdd0), MIT | `d308e466e1a09118d03f677c52e5fbf402f6fdd0` | 160 deterministic Q16.16 input pairs, arithmetic, interpolation, trig, exponentials, logs, square roots, decimal conversions and saturation limits |

SDS builds from `sds.c`. The fixed-point workload links the five `fix16` arithmetic, exponential, square root, string and trigonometric translation units with `-fwrapv`. Both workloads print deterministic records and check invariants. The preflight discards their output after checking each original for repeatability.

## Run from the repository root

Use Apple Silicon macOS, Apple command line tools, Rosetta for x86-64, and Python 3.9 or newer with assertions enabled.

```sh
python3 tests/ghidra_compare/round2_preflight.py --preflight
```

For offline runs add `--archives DIR` with the pinned archives named `sds.tgz` and `fixmath.tgz`. Otherwise the script fetches the two pinned revisions from GitHub. It verifies both SHA-256 digests using the existing comparison helper, extracts and compiles in a temporary directory, and emits aggregate JSON only after every check passes.

For each library, architecture (ARM64 and x86-64) and optimization level (`-O0` and `-O2`), require 20 or more linked API bindings and three clean runs with identical output exceeding 100 lines. The binding count is the number of entry-point shims linking the workload to the original program. It cannot establish how many function bodies execute or whether the workload observes every change. The preflight fingerprint covers the script, build and harness helpers, and workloads. Archive hashes are reported separately.

Freeze the future evaluation protocol and CLI before scoring. These baseline checks do not measure GHOST accuracy.
