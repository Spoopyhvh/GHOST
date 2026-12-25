# Native correctness, round 2

The seven libraries are development inputs. The [independent Parson and LZ4 score](native-coverage.md) stays at 254 matches in 349 observable builds. Running the baseline again reproduced every published program total. Development replay now matches 267 of those 349 builds, or 267 of 287 compiled replacements. Missing bodies (39) and explicitly unsupported builds (23) are unchanged.

## The 33 failures

Thirteen replacements now match on eight runs each. One correction was in the engine and twelve were in the replay adapter. Twenty ARM64 LZ4 helpers still fail. The [per-helper evidence](arm64-outlines.md) gives addresses and caller dependencies for all 26 outlined functions.

| Original failure | Builds | Component | Result |
|---|---:|---|---|
| LZ4 compression stack frames | 4 | Adapter | Fixed. ARM64 at `-O0` and x86-64 at both levels needed 16,424 to 16,496 bytes below entry. Only 15,872 bytes were available. Changing the frame size alone restored the result with the stack probe in place. |
| Parson `json_object_dotget_number` | 2 | Adapter | Fixed on both architectures at `-O2`. A zero SIMD result defined after a call survived a conditional load. Replay discarded it at the closing brace. Both paths now have to supply a current result. |
| Parson `json_serialize_to_buffer_r` | 1 | Engine | Fixed on ARM64 at `-O2`. A double stored at the top of the stack was missing from a variadic call. GHOST includes those eight bytes as a possible argument only with first-slot evidence in the callee. The call stays unverified. |
| ARM64 tail helpers | 3 | Adapter | Fixed by supplying actual incoming x21, x22 or x23 values before the C prologue. |
| ARM64 stack-free helpers | 3 | Adapter | Fixed by passing live registers and publishing the emitted writes. Every decoded instruction and destination must be accounted for. |
| ARM64 helpers with missing operations | 15 | Engine and adapter | Open. Eight reduce to returning x0, two lose comparisons used by the caller, and five omit other register writes. Transporting registers alone cannot reconstruct those effects. |
| ARM64 caller stack effects | 5 | Adapter | Open. Four change the caller's stack pointer or restore its registers. One writes directly into the caller's frame. |

The adapter tests deliberately corrupt a deep store, a conditional SIMD result, a tail argument and a secondary register result. The callers detect all four. A skipped call fails the positive call-count check. The adapter never substitutes the original body for missing effects.

## Seven-library replay

| Library | Observable | Compiled and observable | Matches before | Matches after | Failures after |
|---|---:|---:|---:|---:|---:|
| cJSON | 404 | 361 | 361 | 361 | 0 |
| heatshrink | 94 | 88 | 88 | 88 | 0 |
| md4c | 344 | 292 | 292 | 292 | 0 |
| LibTomMath | 543 | 510 | 510 | 510 | 0 |
| zlib | 491 | 451 | 451 | 451 | 0 |
| LZ4 | 101 | 67 | 37 | 47 | 20 |
| Parson | 248 | 220 | 217 | 220 | 0 |
| **Total** | 2,225 | 1,989 | 1,956 | 1,969 | 20 |

See the [28 program totals](native-round2.csv). Each function build is counted separately for ARM64 and x86-64 at `-O0` and `-O2`. The same stripped programs, two constant controls and workload outputs were used on both sides. An observable build is one where at least one control changed the result or failed. An observable match requires a positive call count, a clean exit and identical output on every run.

Across 2,894 builds, 2,585 replacements compiled, 139 bodies contained explicit unknowns and 170 had no body. Of the compiled replacements, 512 were never called and both constant controls went undetected for 84 more that were called. Neither group counts as an observable match.

The baseline ran each compiled replacement three times. Updated replacements ran eight times apiece. The run covered all 28 programs, including unobservable builds. After the last changes, all 2,585 generated C sources were checked by SHA-256. The 12 that differed from the earlier integration were each rebuilt and replayed eight times. All other C sources and the harness inputs were identical. No observable match regressed and no failure was reclassified as blocked or uncalled. These checks cover this workload only.

## Jump evidence and confidence

The original five libraries still have 52 builds with unresolved jumps. Adding Parson and LZ4 gives 72, split between 48 x86-64 and 24 ARM64 builds. The 48 x86-64 builds have 52 jump sites. Of those sites, 36 use indexed table patterns, ten jump outside the current function directly and six use other indirect transfers.

The x86-64 decoder recognized 25 guarded dispatch tables with 424 case slots, up from one table with ten slots. An independent read of the Mach-O segment bytes confirmed all 424 signed offsets, read-only mappings and local instruction destinations. It checks the index width, its range guard and any adjacent spill and reload. An intervening direct entry, modified index or mismatched stack slot defeats the new rule. Candidate edges appear in the graph. The indirect instruction still says `__jump()` and remains unverified. Best-effort data flow retains other potential destinations, including when a slot is unreadable. All 54 fully modeled function records in the 28 reports matched the baseline byte for byte.

## Default output

The first report checked modeled records and missed changes in the default export without `--best-effort`. Claude's separate 31-file verification of `98611e9` against `c7a061c` found **11 changed files, 36 changed functions and 42 recovered switches**. All affected functions were partial or over budget. No status changed. All 42 modeled functions in that set stayed identical.

A separate comparison on the [round 3 sample](native-round3.md#modeled-output-audit) used the same two round 2 revisions with 28 development programs and 16 thin system slices. It found 67 added switches in 50 functions across 12 images, all x86-64. Of those functions, 28 were partial and 22 were over budget. All 50 changed their graph edges and switch data. Reachability changed in 48 and block boundaries in five. The 28 partial functions also changed their blockers, components, diagnostics, dominators and instruction records. Thirteen changed loop data. Seven functions changed block-local pseudocode. No function changed status and no other part of the default report changed. The two samples overlap and their counts must be kept separate.

The [function inventory](native-round2-default.csv) lists every changed image, function address, status, switch count and changed field in the 44-image comparison. Run `python3 verification/best-effort/default_changes.py BEFORE_CLI AFTER_CLI PROGRAM...` on the same images to compare whole default exports. Use thin system slices and stripped development programs. The [comparison script](default_changes.py) reports changes outside function records as well. A header alone means byte-identical output for all supplied images.

The independent round 2 replay counted 2,053 matches at eight runs each and 20 failures, with no intermittent results. That count includes the 84 called replacements whose constant controls also passed. Removing them gives the 1,969 observable matches above.

## Verification inputs

- Baseline `98611e9` used the CLI with SHA-256 `9ea477e21b02d957df4497baa97f17f1595ee52b394a464387dd811cc655f58b`.
- Engine and replay code at `8ea0a7b` used the CLI with SHA-256 `cef4da6a800ce77f31bf64dcc2132b3c3cbefd8966b23ab3a2ee12128def431d`.
- The [SDS and libfixmath preflight](round2-preflight.json) ran the originals three times per build. Neither library was decompiled or given replacement functions. See [the preflight protocol](../../tests/ghidra_compare/ROUND2_PREFLIGHT.md) for the workloads and pinned sources.

## Reproduce the observable counts

Use Apple Silicon macOS, Rosetta, the Apple command line tools and a built CLI. The [native replay protocol](../../tests/ghidra_compare/FRESH_NATIVE.md) describes the environment and local execution of native programs. Run this from the repository root using the revision under test. Use three repeats for the baseline and eight for the updated code. This command prints development counts only. It skips unobservable replacements, so it does not reproduce the extra diagnostic columns for those builds.

```sh
PYTHONPATH=tests/ghidra_compare python3 - <<'PY'
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import compare as c
import fresh_native as replay

c.SOURCES = {**c.SOURCES, **c.HELD_OUT, **replay.FRESH}
replay.REPEATS = 8
with TemporaryDirectory() as directory, ThreadPoolExecutor(6) as pool:
    work = Path(directory)
    c.fetch(work)
    spawn = work / "spawn"
    c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
    for lib in c.SOURCES:
        for arch in c.ARCHES:
            for level in c.LEVELS:
                counts = replay.run_case(work, spawn, lib, arch, level, pool, False)
                print(lib, arch, level, json.dumps(counts, sort_keys=True), flush=True)
PY
```
