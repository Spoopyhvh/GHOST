# Native correctness, round 5

**2,680 of 2,910 observable development builds matched (92.1%)**, up from 2,663 (91.5%). All 2,663 previous matches held. Both previous failures and 15 newly supported builds matched on all eight runs. No compiled replacement failed or gave intermittent results. There were 109 unsupported builds and 121 without bodies.

The [independent score](round5-score.md) remains 388 of 405 on libfort and iniparser. Those two libraries became development inputs after scoring. The development totals measure agreement on exercised inputs.

## Eleven-library development replay

| Library | Observable | Compiled before | Matched before | Compiled and matched after | Unsupported after | No body |
|---|---:|---:|---:|---:|---:|---:|
| cJSON | 404 | 361 | 361 | 363 | 38 | 3 |
| heatshrink | 94 | 90 | 90 | 91 | 1 | 2 |
| md4c | 344 | 306 | 306 | 310 | 9 | 25 |
| LibTomMath | 543 | 513 | 513 | 516 | 20 | 7 |
| zlib | 491 | 451 | 451 | 452 | 6 | 33 |
| LZ4 | 101 | 67 | 67 | 67 | 4 | 30 |
| Parson | 248 | 226 | 226 | 226 | 13 | 9 |
| SDS | 144 | 131 | 131 | 134 | 6 | 4 |
| libfixmath | 136 | 130 | 130 | 130 | 6 | 0 |
| libfort | 315 | 305 | 305 | 305 | 2 | 8 |
| iniparser | 90 | 85 | 83 | 86 | 4 | 0 |
| **Total** | **2,910** | **2,665** | **2,663** | **2,680** | **109** | **121** |

The [44 program rows](native-round5.csv) separate architectures and flags. The [exact blocker sets](native-round5-blockers.csv) count each unsupported function build once. The [new matches](native-round5-unlocked.csv) list the names, addresses, previous blockers and run counts for all 15 newly compiled functions.

The baseline combines the [verified round 4 numbers](native-round4.md) and the new pair replayed at `bea0238` with CLI SHA-256 `94a899adc2bb0f1a24596707f8bfe2112e5af1f90c78dd3d625278bd4adfa6d9`. The engine and comparison code at `661a8c8` used CLI SHA-256 `53eef46cf42aeae8ea2dd4cb4b3e5cb94fa8c7b8b47ee7ca3137b1fd635a2412`. The packaged CLI copies have that same digest.

Of 4,287 builds, the two constant controls left 1,377 unobserved. The replay reused these classifications on the same images and harnesses, checked each original again, and compiled fresh replacements for each eligible observable build. Six workers ran 21,440 replacement executions. Every match required a positive call count, a clean exit and identical output in all eight runs.

To reproduce the observable totals, use the [development replay command](native-round2.md#reproduce-the-observable-counts) with eight repeats. Import `round2_preflight` and `round4_preflight`. Add `**round2_preflight.SOURCES` to the source dictionary. Replace the call to `c.fetch(work)` with the following steps to include the two latest libraries and generate the iniparser header.

```python
c.fetch(work)
previous = c.SOURCES
round4_preflight.prepare(work)
c.SOURCES = {**previous, **round4_preflight.SOURCES}
```

## Wrong results and regression tests

**No wrong modeled line was found.** We repeated both iniparser failures in isolation three times each before changing code. Both were engine omissions on unverified calls that already warned that stack arguments might be missing. The emitted stores were correct.

| Function | Where | Cause |
|---|---|---|
| iniparser_load_file, ARM64 O0 | `0x1000022dc`, call at `0x1000025e4` | Both variadic pointers were missing from the checked sprintf call. The workload observed the wrong section contents. |
| iniparser_load_file, ARM64 O2 | `0x100001e78`, first affected call at `0x100002058` | The inlined parser lost output pointers to sscanf and the same formatting arguments. Replay stopped with signal 10. |

In both functions, an indexed frame access made outgoing slots look like potential parts of local objects. The callee is an import, so there was no local callee body to confirm a stack read. As a diagnostic, supplying only the stored stack operands in the generated calls made both replacements match. Omitting the stack probe in a separate scratch control fixed neither. The committed change keeps the probe and the original statements.

For supported Apple ARM64 variadic format imports, require the exact loader name, the fixed register prefix and contiguous full-width integer stores. Retain ambiguous slots as possible. [The format-slot test](../../tests/ghidra_compare/test_format_slots.py) covers both imports and rejects a nonvariadic import, a gap and a local reload.

## ABI fixtures

The [matrix](../../tests/ghidra_compare/abi_matrix.py) compiles eleven functions for ARM64 and x86-64 at O0, O1, O2 and Os. It compares one substituted function at a time against the original program. Each workload uses 24 deterministic input sets including boundary values. It tests calls at joins and in loops, integer variadics, ten integer arguments in both directions, a three-word aggregate and its caller, and narrowing and widening with signed and unsigned values. All 88 cases compiled. The [per-function results](native-round5-abi.csv) are separate from the library totals.

Five partial functions were wrong on the first pass and again in isolation. All seven modeled cases matched. After the fixes, **88 of 88 matched**.

- ARM64 O0 `triple` was an adapter fault. GHOST emitted the correct copy from x8 and stores through that copy. The adapter substituted a placeholder because the function had its own stack frame. Replay now captures x8 in an unused x7 before the C prologue for this leaf shape. The printed stores still determine the result.
- ARM64 `consume` at all four levels involved the engine and adapter. The unverified call lacked an explicit indirect destination. At optimized levels the comment mentioned an inferred x8 read, which did not bind the result address. The engine now requires a known frame address at the call and a store at offset zero through x8 or a full-width copy in straight-line callee code. It records a possible x8 argument and the store address. Replay passes that printed value in x8 using a direct-call shim. Missing evidence, unsupported argument shapes and stale aliases do not qualify.
- [The mutation test](../../tests/ghidra_compare/test_indirect_result.py) changes the last result word and checks that replay fails. It also removes the x8 operand and checks that compilation is refused, and overwrites the alias before the store to check that no result is inferred.

Run `python3 tests/ghidra_compare/abi_matrix.py` on Apple Silicon macOS with Rosetta. For a single case, append for example `--only arm64 O0 consume`.

## Jump evidence

In the nine earlier libraries, 48 observable builds had an unresolved jump, 13 as their only blocker. The 48 divide into 15 with direct exits, seven with signed ARM64 word tables, six with ARM64 byte or halfword tables, 14 with x86-64 table-like sequences and six with register or callback targets. Afterward 33 remained jump-blocked, nine with no other blocker. Fourteen newly compiled. One more lost its jump blocker but still required floating-point operations.

The two new libraries added five jump-blocked builds. The x86-64 O2 iniparser_dump_ini tail exit now matches. Across all eleven libraries, the count with unresolved jumps fell from 53 to 37. There were 15 new matches from jump recovery.

- Seven ARM64 switches have an adjacent spill, unsigned SUBS and B.HI range check, matching reload, signed LDRSW offsets and a complete read-only table of local targets. An unexpected address traps in replay. [Regression tests](../../tests/ghidra_compare/test_arm_switch_replay.py) include a wrong case and damaged guards, slots and targets.
- Direct exits must still reach known starts or imports. The frame check now considers every path reaching the exit. A disjoint path cannot overwrite this exit's return slot. A conditional path that bypasses a frame must have only register effects with the preserved state intact. [Negative tests](../../tests/ghidra_compare/test_tail_paths.py) include a clobber at a join and a return-slot overwrite.
- These lines remain unverified. Neither rule publishes guessed callback targets or accepts a partially checked table.

## Default exports

Out of 60 images, 55 complete default exports matched `bea0238` byte for byte. The [full list of changes](native-round5-default.csv) contains ten functions, each gaining one ARM64 O0 switch. Five were in md4c, two in zlib and one each in heatshrink, Parson and SDS. Seven were partial and three over budget. No status changed. All 70 modeled function records in the corresponding best-effort reports were byte-identical.

## Limits and future score

[Scratch measurements](round5-limits.md) cover all 121 observable builds without bodies. No production limit, existing expectation or modeled output changed. The [new preflight](../../tests/ghidra_compare/ROUND5_PREFLIGHT.md) pins libcsv and btree.c. Only their original workloads ran. Observability remains unknown until a future frozen score.
