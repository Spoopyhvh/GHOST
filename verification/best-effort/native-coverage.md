# Native coverage after SIMD and tail-call changes

## Independent replay

GHOST matched **254 of 349 observable builds (72.8%)** from Parson and LZ4. Among 287 compiled replacements, **254 matched (88.5%)**. All 33 failed replacements failed all three replays.

| Library | Observable | No body | Unsupported | Compiled | Matched | Failed |
|---|---:|---:|---:|---:|---:|---:|
| Parson | 248 | 9 | 19 | 220 | 217 | 3 |
| LZ4 | 101 | 30 | 4 | 67 | 37 | 30 |
| Total | 349 | 39 | 23 | 287 | 254 | 33 |

LZ4 on ARM64 at `-O2` accounted for 26 of the 33 failures. The aggregate results cannot distinguish an error in the recovered code from a limitation in call handling or replay. No individual failing function was inspected for this score. A match covers the workload only.

The two libraries produced 837 function builds. Both constant replacements were indistinguishable from the original on 488 builds, which were excluded from the denominator. The [protocol](../../tests/ghidra_compare/FRESH_NATIVE.md) requires three identical original runs, both constant controls, and three matching runs with a positive call count. The [freeze record](native-freeze.json) pins the CLI, sources and protocol before scoring. The [raw totals](native-totals.json) include each architecture and optimization level. The benchmark evaluates GHOST alone.

## Development replay

On the five development libraries, 198 of the 303 previously blocked function builds compiled. In 186 cases, replacing the original with a constant affected the workload, and the recovered replacement matched the original in all three runs. Five more were called and matched, but the controls could not distinguish them from a constant. Seven were never called.

| Architecture | Previously blocked | Observable matches | Called but insensitive | Never called | Still blocked |
|---|---:|---:|---:|---:|---:|
| ARM64 | 170 | 118 | 2 | 4 | 46 |
| x86-64 | 133 | 68 | 3 | 3 | 59 |
| **Total** | **303** | **186** | **5** | **7** | **105** |

The engine changes accounted for 156 newly compilable builds. The remaining 42 had only a terminal trap blocking compilation. The replay adapter now implements this explicit stop effect. Reaching a trap fails the comparison. All 42 matched on paths that avoided the trap.

Of 1,572 previously matching builds, 1,498 produced identical replacement C. All 74 changed replacements were rerun and matched. These historical counts include called functions for which a workload may ignore a result. They use a different denominator from the independent evaluation.

### What changed

- ARM64 now handles selected NEON moves, fills, logical operations, indexed lanes and raw floating-point transfers. x86-64 adds legacy XMM operations including shuffles, packed integer lanes and scalar moves.
- Narrow SIMD memory accesses use `memcpy` to handle unaligned addresses. Scalar memory loads clear the remaining register bits. Indexed writes and legacy scalar register moves preserve the unaffected bits.
- Linked Mach-O branches can become inferred tail calls after a balanced frame restore or in a supported ARM64 leaf. They remain unverified. Computed jumps with insufficient evidence remain unresolved.
- Native replay carries vector arguments separately from integers. It only publishes a SIMD result after a nested call if a fresh definition reaches the return in the same straight-line sequence.

### Checks and scope

The baseline was `0b10098`. The [frozen build](native-freeze.json) used source revision `4f5ddb8`. Development inputs were zlib, cJSON, heatshrink, md4c and LibTomMath, each on ARM64 and x86-64 at `-O0` and `-O2`. A function can contribute four builds. The comparison uses the [native replay adapter](../../tests/ghidra_compare/README.md) and the original full workload output. The two controls return zero or `0x5a5a`. A crash, timeout, missed call or output difference cannot establish a match.

The new instruction tests compare 119 ARM64 and 133 x86-64 assembly cases with emitted C. They run 60,928 and 133,000 comparisons respectively in each of the standard and readable views. These finite tests exercise integer and SIMD register bits and memory. They do not verify floating-point exception state, all calling conventions or every possible input.

Run the development inventory with a built CLI on macOS.

```sh
python3 tests/ghidra_compare/blockers.py > blockers.json
```

This command rebuilds the 20 programs from pinned archives and counts output with explicit unknown operations. It excludes `main` and functions too short for a replacement jump. A missing body is reported separately. An eligible body can still fail compilation or execution. The per-operation totals overlap, while the `sole` counts identify builds with just one type of blocker.

The [inventory for this build](native-blockers.json) records 1,877 eligible bodies, 105 blocked bodies and 75 missing bodies. Unresolved jumps occur in 52 blocked builds, including 37 on x86-64. Nine builds have a jump as their only blocker. The rest frequently combine control flow with missing flag calculations or undecoded instructions.
