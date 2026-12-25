# Independent native replay

Freeze the GHOST CLI and this protocol before collecting results. Use a new corpus for the next independent score after tuning against these results. Keep the original historical comparisons separate. This evaluation measures GHOST alone.

## Inputs

| Library | Source | Workload |
|---|---|---|
| [LZ4 1.10.0](https://github.com/lz4/lz4/tree/v1.10.0/lib) | `lib/lz4.c`, BSD 2-Clause | Four input patterns, 15 lengths, default and accelerated blocks, partial and short destinations, streaming with previous blocks as a dictionary |
| [Parson 1.5.4](https://github.com/kgabis/parson/tree/ec53fb6528b45811df9db0db22cab96a94a96a11) | `parson.c`, MIT | Commented and plain JSON, Unicode escapes, nested edits, array operations, deep copies, schema checks, serialization, invalid inputs |

`fresh_native.py` pins the source archives by SHA-256. Both libraries build as stripped Mach-O programs on ARM64 and x86-64 at `-O0` and `-O2`. The workload lives in a separate library. The executable given to GHOST contains neither the workload nor the debug information used to select function entries.

## Running on Apple Silicon

Use macOS with Apple command line tools, Python 3.9 or newer and Rosetta for x86-64. Run from the repository root. The original and replacement programs execute locally. Use a disposable test environment with no sensitive data.

```sh
python3 tests/ghidra_compare/fresh_native.py --preflight
export GHOST_TEST_CLI="$PWD/dist/GhostCLI"
python3 tests/ghidra_compare/fresh_native.py --smoke
shasum -a 256 "$GHOST_TEST_CLI"
```

Preflight builds all eight original programs and checks that the workload outputs are repeatable without invoking GHOST. Smoke tests the full method on the development library heatshrink at ARM64 `-O2`. The smoke run uses no evaluation inputs.

Record the chosen CLI digest, source revision and preflight protocol digest before the independent run. Supply the recorded CLI digest as `FROZEN_SHA256`.

```sh
python3 tests/ghidra_compare/fresh_native.py --score "${FROZEN_SHA256:?}" --jobs 6 > native-totals.json
```

For offline use, add `--archives DIR` with `parson.tgz` and `lz4.tgz`, or `heatshrink.tgz` for smoke. The default fetches only the selected pinned archives. Extraction, tool output, recovered code, compilation artifacts and per-function data stay in a temporary directory removed on normal exit. Only aggregate JSON remains. A failed run has no score.

## Counting rules

1. Run the original three times. Require clean exits, more than 100 output lines and identical output. Workloads check invariants and print return values, JSON texts and byte-buffer hashes via the existing comparison harness.
2. Count debug function entries except `main`. Exclude entries too short for a jump. Replace each remaining function with each of two constant returns, zero and `0x5a5a`. Count a build as observable when at least one control changes the output or fails to finish normally. A control infrastructure failure aborts the run.
3. Run GHOST with `--best-effort` on each stripped program. Count observable entries with no recovered body, explicit unknown operations or failed compilation separately. Use the same adapter and calling convention as [the native comparison](README.md).
4. Replay each compiled replacement three times. A match requires a positive call count, clean exit and identical workload output every time. Mixed outcomes count as intermittent failures. A crash, timeout, missing call or output difference fails that replay.
5. Report `matched / observable` for end-to-end coverage and `matched / compiled` for agreement among compiled replacements. A function compiled in four configurations can count four times. Missing categories have zero entries. Agreement is specific to the workload and cannot establish semantic equivalence.
