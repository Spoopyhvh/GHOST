# Round 8 correctness

The baseline is `7623c01` on the local higher-limit trial. The initial measurement used `b573181` on `round8/correctness` with CLI SHA-256 `f8316ea840fdd719b9c46aace18042a3d0df27c8346be3fe8b86a51b118e1beb`. The final engine is `674091f`. Its release CLI and both packaged copies have SHA-256 `90ab019de299f3222e0b01f2bfe1deeac0386e4f93406fefa25dab751990c442`. The limits did not change in this round.

## Previously wrong results

All [54 previously wrong callers](round8-repairs.csv) now match. No previously matched substitution in those two batches was lost. All 54 were engine omissions at unverified calls in partial functions. The call confidence remains unverified. The new input evidence is inferred. Replay uses the printed arguments. No values come from function names, source types or the oracle.

- **18 forwarded inputs.** At x86-64 O1, O2 and Os, six callees read rdx or dl on a path after a conditional branch. The former common-path scan missed the reads. The new walk carries a set of still-live incoming registers along decoded edges. At a join, an unchanged input on either path is enough. A write kills that input for the path. Unknown effects and unresolved transfers stop it. A resolved direct call can forward evidence into the callee. The search never resumes past the call. It processes up to 64 work items with at most three nested calls.
- **36 incoming stack objects.** Nine System V callers at four optimization levels copied structures into outgoing stack slots while integer registers remained available. The callee took an incoming address or used an indexed memory source. The caller independently showed the contiguous bytes transferred. There were four 32-byte, twenty 48-byte and twelve 64-byte copies. These are the inferred byte ranges passed on the stack. Neither an aggregate type nor a bound on every runtime index follows from that observation.
- **ARM64.** Both omissions reproduced in small assembly fixtures. The register walk handles both architectures. Incoming addresses start at entry SP on ARM64. The x86-64 return address is excluded. A System V object-copy inference does not apply to ARM64. Where an indexed input is unresolved, the line says stack arguments are missing, `call.missingStackArguments` gives the access and reason, and replay refuses. No ARM64 random result was wrong in the original batches.

The [negative controls](../../tests/callee_paths.py) cover full overwrites on both paths, a local array, saved registers, the return address, a gap in the stores, an unrelated copy, an out-of-range displacement, a call, an unknown effect and the search bound. An initial copy check recovered 26 structures, refused one scalar copy and still missed nine arithmetic memory sources. The nine differences reproduced twice each with clean exits. The [copy controls](../../tests/ghidra_compare/test_stack_object.py) check both widths, force a wrong chunk and require different output. They also require an explicit unsupported result and direct compilation refusal for a missing input. An early candidate also misclassified the overflow pointer of variadic callees that conditionally save the vector bank. That pointer alone no longer implies a missing stack object. See the [LLIR rules](../../docs/LLIR_SPECIFICATION.md).

## Development and fresh seeds

The [32 program rows](round8-seeds.csv) cover ARM64 and x86-64 at O0, O1, O2 and Os. Each batch has 96 seeds. Each seed contributes a program and may also contribute separately tested helpers. The native originals must agree across optimization levels on each architecture. Every substitution compares just one function against the original workload with 112 input sets per entry point.

| Sample | Generator | Seeds | Builds | Matched | Wrong | Unsupported | Modeled matches |
|---|---|---|---:|---:|---:|---:|---:|
| Development | Original | 7200–7295 | 1,216 | 1,174 | 0 | 42 | 200 |
| Development | Paths | 8400–8495 | 1,752 | 1,660 | 0 | 92 | 158 |
| Fresh | Original | 10500–10595 | 1,216 | 1,183 | 0 | 33 | 196 |
| Fresh | Paths | 11520–11615 | 1,840 | 1,761 | 0 | 79 | 177 |

The development batches went from 2,780 to 2,834 matches, 54 to zero wrong and 134 to 134 unsupported. The two fresh batches ran at the initial freeze. Neither was used for tuning. A later correction from the library review is reported separately below. They produced 2,944 matches and 112 unsupported cases. All 731 modeled builds across the four batches matched. No compilation failed. The fresh batches are a test of new seeds from known generators. The independent libraries remain reserved.

Run the following commands separately using the [matrix prerequisites](../../tests/ghidra_compare/ABI_MATRIX.md). Use a fresh directory with `--keep` to retain the builds, or append `--only ARCH LEVEL FUNCTION` to isolate a substitution.

```sh
python3 tests/ghidra_compare/abi_matrix.py --jobs 7 --group random --count 96 --seed 7200
python3 tests/ghidra_compare/abi_matrix.py --jobs 7 --group random --count 96 --paths --seed 8400
python3 tests/ghidra_compare/abi_matrix.py --jobs 7 --group random --count 96 --seed 10500
python3 tests/ghidra_compare/abi_matrix.py --jobs 7 --group random --count 96 --paths --seed 11520
```

## Full matrix, library replay and follow-up

The original matrix gave 831 matches, nine unsupported and zero wrong. The 840 rows were identical to round 7. All 144 modeled cases matched. The [eleven-library replay](native-round8.csv) repeated the same 44 builds with seven workers. The 1,377 unobserved entries retained their previous classifications. All 2,910 observable results were unchanged. There were 2,734 matches, 125 unsupported, 51 without a body and zero failed, intermittent or refused compilations. Each match required eight clean executions, a positive call count and output equal to the original. The full run made 21,872 replacement executions. The [reproduction instructions](native-round5.md#eleven-library-development-replay) still apply.

Reviewing call evidence exposed a false input despite matching output. In LibTomMath ARM64 O2, `mp_log_n` at `0x1000033b8` calls a helper at `0x100003428`. The decoder reports the destination among the reads of `sbfx x6, x5, #0, #1` at `0x100009f3c` and `sxtw x5, w17` at `0x100009f2c`. Both overwrite the destination. The candidate incorrectly inferred extra registers. The final ARM64 boundary check uses only the source operands of shifts, extracts and extensions. [Regression tests](../../tests/callee_paths.py) reject false reads of the destination and require positive evidence when the source actually aliases it. Each negative control failed before its correction.

The final checks reused only identical exports. In all 44 library images, just the one `mp_log_n` record differed from the initial run. It matched on eight fresh isolated executions. After that substitution, every executable replay source had the same digest as in round 7. Thirty-nine library records changed only register argument reasons relative to round 7.

The [56 comparisons](round8-freeze-check.csv) use the actual stripped input images from the matrix and four generator batches. Each initial export was checked against the report used during scoring. The [36 changed records](round8-rechecks.csv) were each recompiled and rerun alone. They comprised six matrix builds, 18 original-family development builds and 12 original-family fresh builds. All 36 matched both times. The paths generator outputs were identical. The measured totals did not change.

The complete `scripts/test.sh` suite passed at both checkpoints. The final run used the signed release bundle, all six Lua runtimes and a rebuilt ASan and UBSan CLI. The 60-second native parser run accepted 2,766 inputs and rejected 5,682, with zero findings. The separate seven-reader fuzz run also had zero findings.

## Complete export comparison

The [digest ledger](round8-exports.csv) covers both modes on 112 baseline images. All 224 before digests agreed with round 7. The [changed records](round8-changes.csv) identify the exact fields. The 44 development images and 16 system images had byte-identical defaults, including the original 70 modeled functions and the four libfort models added by the limits trial. All 24 matrix images and 16 development generator images also kept their default exports.

Exactly two default records changed. Both are `make_pair` in ARM64 PE `probe.dll`. They became partial because the scalar-only model omitted x1. At O0 the function is at `0x1800010b0` and the load at `0x1800010e0`. At O2 the function is at `0x180001034` and the EOR at `0x18000103c`. Both now retain the second word. The general Microsoft ARM64 call convention remains unknown.

Best-effort exports changed in 150 functions, including the two above. There were 39 changes in library images, ten in system images (six awk and four sed), nine in matrix images, 88 in the two development generator batches and four in PE fixtures. In the AMD64 PE client the two calls to `probe.dll!ExitThread` at `0x14000110c` and `0x1400010e4` now preserve fallthrough. Non-returning inference requires both a known DLL and an exact export. The provider alone is case-insensitive. The [Windows study](../../docs/WINDOWS_ACCURACY.md#round-8-corrections) records 512 pair comparisons, detected high-word faults, 2,304 scalar comparisons and the deferred gaps. These were host-side comparisons. No Windows process was run.

## Moving the fixes independently

A temporary Git index based on `round7/second-result` at `6b49c1e` accepted all seven code and test patches without the higher limits. This was an applicability check only. Include the independent generator commit `d1bfbbb` for the new copy fixture on that branch. The subsequent PE study update `b573181` depends on the separate Windows study.

| Commit | Scope |
|---|---|
| `ad78afc` | Bounded register reads and negative controls |
| `93cbd80` | Only changed expectation, in `tests/best_effort_callee.py`. A reachable branch reads the incoming x1 or rsi in `f_late`, so the test now requires possible callee-read evidence. |
| `3397625` | Incoming stack objects, caller copy evidence, replay refusal and mutation tests |
| `540c02b` | Microsoft ARM64 second-result check |
| `0a538ad` | Provider-specific PE non-returning imports |
| `670fe29` | Use ARM64 boundary reads for the direct input walk |
| `674091f` | Correct extension aliases at ARM64 boundaries |
