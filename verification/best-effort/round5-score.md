# Independent replay of libfort and iniparser

GHOST matched **388 of 405 observable builds (95.8%)**. Among the 390 compiled replacements, **388 matched (99.5%)**. Both failed replacements failed all three replays.

| Library | Observable | No body | Unsupported | Compiled | Matched | Failed |
|---|---:|---:|---:|---:|---:|---:|
| libfort | 315 | 8 | 2 | 305 | 305 | 0 |
| iniparser | 90 | 0 | 5 | 85 | 83 | 2 |
| Total | 405 | 8 | 7 | 390 | 388 | 2 |

Both failures are iniparser on ARM64, one at `-O0` and one at `-O2`.

**The workloads exercise less than half of the code.** Of 1,065 function builds, 660 (62%) were not observable and are not in the denominator. In the [SDS and libfixmath score](round4-score.md) this was 48 of 328 (15%). The libraries also differ in how hard they are to recover, so the two scores do not measure an improvement.

The engine and replay adapter are those of round 4 at `bea0238`. The [freeze record](round5-freeze.json) was committed before GHOST read either library. This was the only scoring run. An earlier attempt stopped while compiling the original iniparser, before GHOST ran, because the scorer did not generate `version.h`. No function was inspected before this report. The [raw totals](round5-totals.json) list each build. The [protocol](../../tests/ghidra_compare/FRESH_NATIVE.md) and its counting rules did not change. The [workloads](../../tests/ghidra_compare/ROUND4_PREFLIGHT.md) and sources were pinned in round 4. A match covers the workload only.

To repeat the run, build that revision and pass the digest from the freeze record:

```sh
python3 tests/ghidra_compare/round4_score.py --score CLI_SHA256 --jobs 6
```

libfort and iniparser become development libraries after this report. The next independent score needs new ones.
