# Round 5 originals-only preflight

Reserve these two libraries for the next independent score. No decompiler, instrumentation, constant controls or replacements run during preflight.

| Library and pinned revision | Archive | SHA-256 |
|---|---|---|
| [libcsv](https://github.com/rgamble/libcsv/tree/b1d5212831842ee5869d99bc208a21837e4037d5), LGPL-2.1-or-later | [csv.tgz](https://codeload.github.com/rgamble/libcsv/tar.gz/b1d5212831842ee5869d99bc208a21837e4037d5) | `328ccd918edeeeea52164f7c43500d3ce2f039594c0c81b0aa2e6041bce88ec4` |
| [btree.c v0.6.4](https://github.com/tidwall/btree.c/tree/d53aaddbe282cc32253e5a5e9f5b17f3de2056a2), MIT | [btree.tgz](https://codeload.github.com/tidwall/btree.c/tar.gz/d53aaddbe282cc32253e5a5e9f5b17f3de2056a2) | `64499f29b282554855c0d91441cf38e6887af0087d2ebc96c9d4ee195299850e` |

## Workloads

Both projects ship a single implementation file and a public header. The workloads use the public interfaces and check the results of both reads and mutations.

- [libcsv](csv_workload.c) compares memory and stream writers at ten binary input lengths and two quote settings, checks short destinations, and parses the results in chunks. It exercises embedded zeros, doubled quotes, multiline fields, empty and null fields, custom delimiters, spaces, record terminators, strict parse errors and a bounded allocator. It records field hashes, row boundaries, consumed bytes, buffer capacities and error messages.
- [btree.c](btree_workload.c) inserts 113 key/value pairs in sorted and permuted orders at three node capacities. It replaces values after cloning and checks that the snapshot still contains the original values. It exercises bulk loading, custom search, hints, ascending and descending scans with early termination, bidirectional iteration, seeking, deletion, alternating minimum and maximum removal, a failed item copy, recovery and clearing. It checks records against an independent array and prints pair hashes and tree heights.

The [aggregate record](../../verification/best-effort/round5-preflight.json) reports 22 linked API bindings for libcsv and 33 for btree.c. Only the later frozen scoring run can measure how many builds have observable behavior under the constant controls.

## Reproduce

Use Apple Silicon macOS with Apple command line tools, Rosetta for x86-64 and Python 3.9 or newer with assertions enabled. Run from the repository root.

```sh
python3 tests/ghidra_compare/round5_preflight.py --preflight
```

For offline runs, add `--archives DIR` containing both archives under the names above. Each library builds serially at `-O0` and `-O2` for ARM64 and x86-64. Each build needs at least 20 linked API bindings and three clean runs with identical output exceeding 100 lines. The JSON fingerprint covers the preflight code, build and harness helpers, and workloads.

## Scorer handoff

Freeze the CLI and protocol before scoring. Use `round5_preflight.SOURCES` and call `round5_preflight.prepare(work, archives)` in a fresh temporary directory before building. If the scorer has already staged both archives there, call `prepare(work)`. This sets the source list, verifies the archive hashes and extracts the two build-ready trees. It uses the original `compare.fetch` internally. Both `libcsv.c` and `btree.c` compile directly without generated files.
