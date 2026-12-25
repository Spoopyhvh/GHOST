# Next independent native evaluation

Reserve these two libraries until the next freeze. The preflight compiles and runs only the original programs. It does not invoke a decompiler, replace functions or measure coverage.

| Library | Pinned source archive | SHA-256 |
|---|---|---|
| [libfort v0.5.2](https://github.com/seleznevae/libfort/tree/0d16bee7eca0e25f4fca82e4d06249b28fd09359), MIT | [fort.tgz](https://codeload.github.com/seleznevae/libfort/tar.gz/0d16bee7eca0e25f4fca82e4d06249b28fd09359) | `e56faae5122c4a313349d00a6ce0d2613278d263fe4559594bf1402819675aaa` |
| [iniparser v4.3.2](https://github.com/ndevilla/iniparser/tree/4fff3f22b63819d30ad5c2e4d7c7df9ec272cffc), MIT | [iniparser.tgz](https://codeload.github.com/ndevilla/iniparser/tar.gz/4fff3f22b63819d30ad5c2e4d7c7df9ec272cffc) | `d45bdff79418c1f1df467da15941cef9270b33f7e04e3aed7c61f2b3da5ae270` |

[libfort](fort_workload.c) builds from the release's amalgamated `lib/fort.c`. The workload constructs 18 tables with different sizes, alignments, borders, multiline cells, separators, spans and formatted values. It checks row and column counts, compares copies before edits and confirms that edits leave the original unchanged. The output includes hashes of rendered bytes and cursor positions.

[iniparser](iniparser_workload.c) builds from `src/dictionary.c` and `src/iniparser.c`. The preparation helper fills the release's version header template with 4.3.2. The workload parses 15 in-memory configurations with repeated sections, duplicate keys, quotes, comments, empty values, mixed case, booleans and hexadecimal numbers. It checks typed values and mutations, records serialized output and exercises growth, replacement, deletion and lookup on 200 dictionary entries.

## Reproduce

Run on Apple Silicon macOS with Apple command line tools, Rosetta and Python 3.9 or later with assertions enabled.

```sh
python3 tests/ghidra_compare/round4_preflight.py --preflight
```

For offline use add `--archives DIR` with the two named archives. The helper verifies both hashes before building. It runs serially in temporary storage. Each library builds at `-O0` and `-O2` for ARM64 and x86-64. The same checks as round 2 require at least 20 linked API shims, over 100 output lines and three successful runs with identical output per program.

The [aggregate record](../../verification/best-effort/round4-preflight.json) fingerprints the workloads, preflight scripts and harness helpers. Binding counts measure linked entry points only. Freeze the scoring protocol and CLI before any decompiler or replacement run.
