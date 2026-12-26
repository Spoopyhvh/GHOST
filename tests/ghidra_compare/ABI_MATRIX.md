# Native ABI matrix

Run on Apple Silicon macOS with Clang, Rosetta and a built `dist/GhostCLI`. Set `GHOST_TEST_CLI` to test another build. No source downloads or external library workloads are involved.

```sh
python3 tests/ghidra_compare/abi_matrix.py --quick
python3 tests/ghidra_compare/abi_matrix.py --jobs 5 --keep build/abi-run >build/abi-run.jsonl
python3 tests/ghidra_compare/abi_matrix.py --group abi_extended --only arm64 O2 bytes_16
python3 tests/ghidra_compare/abi_matrix.py --group random --seed 6009 --count 1 --only arm64 O2 fuzz_6009
```

Use a fresh path for `--keep`. The full run writes one JSON object per function build and exits nonzero on a wrong result or compilation failure. The [round 7 trial](../../verification/best-effort/native-round7.md) covers the previously missed two-register returns. Unknown operations and missing bodies are counted separately. The quick run requires every selected result to match and every selected symbol to be present.

## What runs

The matrix builds ARM64 and x86-64 at O0, O1, O2 and Os. For each group and architecture it runs the original three times per level and checks the output against O0 before substituting any function. Even a filtered run compares the O0 and O2 originals. Each replacement runs alone in a fresh process, with every other function still native. A match requires a clean exit, a positive call count and byte-identical workload output. A match covers only the inputs and observable effects tested.

| Group | Functions per image | Input sets | Coverage |
|---|---:|---:|---|
| `abi` | 11 | 24 | Original join, loop, stack, variadic, hidden-result and narrow-value cases |
| `abi_extended` | 56 | 48 | Aggregates, mixed arguments, callback tables, live values across calls, recursive and nested control flow, integer widths, 128-bit products, memory copies and state |
| `random` | 38 by default | 112 | 24 generated entry points and 14 separately substituted helpers |

The aggregate workload checks every returned byte for sizes 1 through 16. It places a two-word structure before, at and beyond register exhaustion and checks a trailing scalar. Both tested targets spilled the whole pair with one integer register free. The cases also exercise arguments distributed between registers and stack, and a 24-byte object passed indirectly on ARM64 and by value on the x86-64 stack.

## Replay by seed

`abi_random.generate(seed)` returns one C program fragment and one workload statement. The seed selects a family modulo 12 and a private random stream varies operands, operations, constants, widths and comparisons. The default batch covers 6000 through 6023. Each generated function has a unique suffix. To retain the original image layout when isolating one function, leave the batch settings unchanged and use `--only`. A single-seed build preserves the source and inputs but addresses may move.

The generator uses unsigned wrapping arithmetic, bounded shifts, nonzero divisors, representable signed division, initialized storage, bounded recursion and exact variadic types. The original comparison checks optimization sensitivity. It cannot prove the absence of undefined behavior.

For the separate [control-flow and memory search](../../verification/best-effort/round7-random.md), use `--group random --paths --seed 8400 --count 96`. The six families cover switch dispatch, nested arrays, linked nodes, string scans, call chains and multiple exits. The [round 8 replay](../../verification/best-effort/native-round8.md) separates the 54 previously wrong callers from fresh seeds. A missing stack object is unsupported. The harness also refuses to compile it directly.

## Quick checks

`scripts/test.sh` runs the 26 named comparisons in `QUICK`. Eight additional substitutions corrupt emitted effects in copies of those functions. They zero a high product word, perturb a call result, select the wrong callback, damage a stack copy, erase a packed argument or change an argument to an indirect-result call. Each mutation must compile, exit cleanly and give different output. A timeout, signal or rejected compilation fails the control.
