# Independent replay of SDS and libfixmath

GHOST matched **228 of 280 observable builds (81.4%)**. Among the 240 compiled replacements, **228 matched (95.0%)**. All 12 failed replacements failed all three replays.

| Library | Observable | No body | Unsupported | Compiled | Matched | Failed |
|---|---:|---:|---:|---:|---:|---:|
| SDS | 144 | 4 | 26 | 114 | 112 | 2 |
| libfixmath | 136 | 0 | 10 | 126 | 116 | 10 |
| Total | 280 | 4 | 36 | 240 | 228 | 12 |

Of the 12 failures, 8 are in libfixmath at `-O0`, four on each architecture. The other four are ARM64 at `-O2`, two in each library. SDS on x86-64 at `-O2` has the lowest coverage: 9 of 31 observable builds compiled and all 9 matched.

The [previous score](native-coverage.md), 254 of 349 on Parson and LZ4, used other libraries. The difference between the two scores is not a measured improvement.

The engine is `main` at `1fe1595`. The [freeze record](round4-freeze.json) was committed before GHOST read either library. This was the only scoring run, and no function was inspected before this report. The [raw totals](round4-totals.json) list each build. The [protocol](../../tests/ghidra_compare/FRESH_NATIVE.md) and its counting rules are those of the previous score. The [workloads](../../tests/ghidra_compare/ROUND2_PREFLIGHT.md) and sources were pinned in round 2. A match covers the workload only.

The libraries produced 328 function builds. Both constant controls went undetected on 48, which are not in the denominator.

To repeat the run, build that revision and pass the digest from the freeze record:

```sh
python3 tests/ghidra_compare/round2_score.py --score CLI_SHA256 --jobs 6
```

SDS and libfixmath become development libraries after this report. The next independent score needs new ones.
