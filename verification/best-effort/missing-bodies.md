# Why 170 native function builds have no body

The [round 2 replay](native-round2.md) recorded **170 missing bodies among 2,894 function builds**. The semantic pass declined 133 oversized functions. The other 37 starts lay beyond the end of the decoded instruction stream for LZ4 on ARM64 at `-O0`. These counts exclude the 139 bodies with explicit unknown operations. They include builds the workloads may never reach.

The largest group is the **100 functions over both semantic limits**. A change to instruction handling alone would leave their block count above the limit, and a change to block handling alone would leave their instruction count above the limit. For a separate investigation of decode coverage, the 37 LZ4 starts provide a single reproducible case. No limit was changed for this inventory.

## Criteria

- **Blocks only** means more than 128 graph nodes and at most 512 decoded instructions.
- **Instructions only** means more than 512 decoded instructions and at most 128 graph nodes.
- **Both** means both thresholds were exceeded. All three categories require the engine's `budget` status. The diagnostic counts the nodes in the function graph and the decoded instructions from the function start up to, excluding, its end. These match [the semantic pass](../../Sources/GhostCore/Semantics.mm) and [block limit](../../Sources/GhostCore/Flow.hpp).
- **Outside decode** requires a missing function entry, a report that reached its instruction limit and a start at or beyond the end of the last decoded instruction. The LZ4 report contains 65,536 instructions ending just before `0x100040548`. The first missing start beyond that boundary is `0x100040564`. No missing starts fell inside the decoded range.

## Architecture and optimization

| Target | Builds | Blocks only | Instructions only | Both | Outside decode | Missing |
|---|---:|---:|---:|---:|---:|---:|
| ARM64 `-O0` | 811 | 3 | 6 | 26 | 37 | 72 |
| ARM64 `-O2` | 669 | 2 | 2 | 22 | 0 | 26 |
| x86-64 `-O0` | 814 | 3 | 8 | 26 | 0 | 37 |
| x86-64 `-O2` | 600 | 6 | 3 | 26 | 0 | 35 |
| **Total** | **2,894** | **14** | **19** | **100** | **37** | **170** |

## Libraries

The first two numeric columns split the missing builds by architecture. The next four split the same builds by reason.

| Library | ARM64 | x86-64 | Blocks only | Instructions only | Both | Outside decode | Missing |
|---|---:|---:|---:|---:|---:|---:|---:|
| cJSON | 0 | 3 | 3 | 0 | 0 | 0 | 3 |
| heatshrink | 1 | 1 | 0 | 0 | 2 | 0 | 2 |
| LibTomMath | 8 | 4 | 2 | 4 | 6 | 0 | 12 |
| LZ4 | 59 | 27 | 1 | 0 | 48 | 37 | 86 |
| md4c | 11 | 14 | 4 | 0 | 21 | 0 | 25 |
| Parson | 3 | 6 | 2 | 0 | 7 | 0 | 9 |
| zlib | 16 | 17 | 2 | 15 | 16 | 0 | 33 |
| **Total** | **98** | **72** | **14** | **19** | **100** | **37** | **170** |

## Reproduction

Use the round 2 source revision `c7a061c` with the [diagnostic](missing_bodies.py), the Apple toolchain described in the [native protocol](../../tests/ghidra_compare/FRESH_NATIVE.md) and the round 2 CLI. Its SHA-256 is `cef4da6a800ce77f31bf64dcc2132b3c3cbefd8966b23ab3a2ee12128def431d`. The inventory from a clean rebuild was byte-for-byte identical to the inventory from cached reports. Each of the 28 program counts was checked against the [round 2 missing column](native-round2.csv).

Supply the pinned archives as `cjson.tgz`, `heatshrink.tgz`, `lz4.tgz`, `md4c.tgz`, `parson.tgz`, `tommath.tgz` and `zlib.tgz`. The script uses the archive hashes in `compare.py` and `fresh_native.py`. It rebuilds in a temporary directory, analyzes only these seven development libraries and runs no replacement tests.

```sh
GHOST_TEST_CLI="$PWD/dist/GhostCLI" python3 verification/best-effort/missing_bodies.py --archives /path/to/archives
```

Alternatively, pass `--cache /path/to/round2` in place of `--archives` to read the original replay directory. That mode needs its `manifest.json`, the 28 stripped programs and their cached reports keyed by program and CLI bytes. It neither generates new reports nor writes to the cache. The diagnostic prints aggregate JSON and leaves the recorded scores unchanged.
