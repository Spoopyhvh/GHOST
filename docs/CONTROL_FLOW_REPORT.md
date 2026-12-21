# Control flow and function discovery

The existing native pass partitions decoded instructions, constructs observed direct successors and computes dominators, postdominators, natural loops and cyclic components. Titan validates the block partition before using its terminals. The region printer simplifies an empty arm only when the immediate postdominator provides the join. Reversing phi labels in an otherwise plausible diamond now fails structural SSA validation whenever an incoming definition fails to dominate its claimed edge.

Across the 18 zlib objects, both engines found all 56 text-symbol starts and reported no additional function starts. LLVM and GHOST agreed on all 4,134 decoded instruction starts. These are symbol-bearing object files. The data supply neither a stripped-code discovery denominator nor a per-edge CFG oracle. The historic native CFG audit also exercised independent dominator pairs and control mutations. No new optimized jump-table algorithm, exception-edge reconstruction or stripped-image recall result is claimed.

[SSA verification](MLIR_SPECIFICATION.md) · [Corpus measurements](REAL_WORLD_BENCHMARKS.md)

## Linked and stripped discovery

A second experiment linked all three zlib modules into Mach-O executables on both architectures, at three optimization levels, with and without debug information. The unstripped text-section symbol table supplied the reference for each pair. Each stripped binary retained the exact text bytes and load address of its companion. The twelve builds contain 124 reference function-start instances. Duplicate builds and retained linker metadata limit generalization.

The baseline missed 18 x86-64 entries. After a return, an odd run of linker zero-fill was decoded in pairs and the final zero absorbed one or more prologue bytes. The scalar pass requires an instruction boundary at a candidate start, so even function-start metadata failed to recover that function. Titan bounds this special case to x86, an observed return, a nonempty all-zero interval of odd length and a recorded metadata entry within the same executable section. It retains the final zero as unknown and restarts decoding at the recorded entry. It never searches for guessed prologue bytes.

The paired benchmark improved from 106/124 to 124/124 recovered entries on both symbol-bearing and stripped executables. Neither engine reported an extra entry inside the measured text sections. The independent regression preserves genuine fallthrough and nonzero instruction prefixes. The experiment measures metadata-assisted recovery. Binaries without usable function-start metadata require separate testing.

[Linked and stripped evidence](../verification/titan/zlib-stripped.json) · [Native regression](../tests/titan_padding_discovery.py)

The observed return and zero bytes do not prove the gap unreachable from every other entry. Conflicting overlapping x86 streams are outside the linear model. An analyst can inspect the retained bytes and the separately decoded reachable stream. A proof at a supported entry remains specific to the original bytes and explicit observation model.
