# Real-world evaluation protocol

The initial evaluation corpus comprises all emitted text functions in three unmodified zlib 1.3.1 translation units, adler32.c, compress.c and uncompr.c. The checksum, compression and decompression wrapper modules exercise integer computation, pointer accesses and external calls. The preregistered scalar subset consists of every exported function in these files whose parameters and return type are all integers: adler32_combine, adler32_combine64 and compressBound. All architecture and optimization variants count, including wrappers. No module has been used to select the initial Titan instruction changes.

Use the upstream zlib-1.3.1.tar.gz archive with SHA-256 9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23. Source and its zlib license remain in the archive. The benchmark compiles stock Mach-O objects for arm64 and x86_64 at -O0, -O1 and -O2 with Apple clang, then feeds identical objects to both engines. Retained text symbols supply an independent entry-point reference. Precision and recall are conditional on this symbol reference. It does not establish complete CFGs or stripped-image boundaries.

For every matched function, record the engine's model status and reachable opaque IR rows. Count a reconstructed scalar subset member as sample-validated only after recompiling its C output and comparing its full LP64 return against the original symbol. Use fixed boundary arguments and a seeded per-symbol pseudorandom sequence. Other modeled members remain behaviorally unverified. This corpus provides no source-level type or structure recovery oracle.

[Upstream archive](https://zlib.net/fossils/zlib-1.3.1.tar.gz)

## Results on Apple Silicon

| Measured across 18 objects | 9.2 baseline | Titan development checkpoint |
|---|---:|---:|
| Reference function starts / reported / matched | 56 / 56 / 56 | 56 / 56 / 56 |
| LLVM instruction starts / reported / matched | 4,134 / 4,134 / 4,134 | 4,134 / 4,134 / 4,134 |
| Opaque reachable IR rows / total | 914 / 4,109 | 873 / 4,109 |
| Sample-validated reconstructions / full corpus | 3 / 56 | 6 / 56 |
| Sample-validated reconstructions / declared scalar subset | 3 / 18 | 6 / 18 |
| Partial variants, full corpus | 53 | 50 |
| Full-register return comparisons | 3,768 | 7,536 |
| Observed disagreements on compared returns | 0 | 0 |

All six candidate reconstructions are builds of compressBound. Titan added the three ARM64 builds. Each build ran 1,256 input triples. For this one-argument function, the boundary product repeats inputs across the two ignored arguments. Checks covered modular overflow and native x86-64 execution under Rosetta. No variant of either Adler combination routine was reconstructed. No source recovery gain has been demonstrated for zlib's pointer-heavy checksum or decompression functions. The six configurations per source file share source and sometimes instruction bodies.

The independent decode comparison uses Apple LLVM otool's disassembly of the text section. It compares the address sets and preserves differences in each row. Equal starts do not validate decoded operands, CFG edges or lifted semantics. Cache state was uncontrolled. Single CLI wall times include process startup and JSON parsing. These timings cannot establish a performance improvement.

[Machine-readable paired outcomes and hashes](../verification/titan/zlib-paired.json)

## Reproduction

The checked-in source subset contains the original license. The runner checks a digest over the names and SHA-256 hashes of all seven files before compiling. It also accepts the upstream archive as the first argument. It invokes the installed Apple clang, nm and otool and links against the macOS SDK zlib for external references. Only the three named scalar subset symbols are executed. The observed compiler was Apple clang 21.0.0 (clang-2100.4.1.1).

```sh
python3 tests/titan_zlib.py tests/corpus/zlib-1.3.1 /absolute/path/to/9.2/GhostCLI /absolute/path/to/Titan/GhostCLI zlib-paired.json
```

The dataset covers symbol-bearing Mach-O object files. Debug metadata, stripped binaries, dynamically linked applications, other libraries, indirect-call behavior, external side effects and generalization to unseen source remain outside this measurement.

## Linked and stripped follow-up

Twelve further builds of the same source subset were linked with a controlled entry point, for both architectures at three optimization levels with both debug and non-debug compilation. Each binary was also stripped. The runner verifies the text-section bytes and virtual address before comparing starts against its unstripped companion. The 9.2 CLI recovered 106/124 starts and Titan recovered 124/124 in the stripped binaries. Precision against the text-symbol reference was 100% for both. Across the twelve stripped files, twelve text-associated symbols remained in the nm output, including linker symbols outside the measured interval. This dataset was used to diagnose and repair the decoder boundary issue. It is a regression dataset for that improvement.

[Paired linked/stripped results](../verification/titan/zlib-stripped.json) · [Reproduction script](../tests/titan_stripped.py) · [Cause and applicability](CONTROL_FLOW_REPORT.md)
