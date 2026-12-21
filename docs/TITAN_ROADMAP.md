# Operation Titan engineering gates

The development checkpoint covers verified portions of several gates. Milestone tags require the entire corresponding gate.

| Gate | Acceptance evidence still required for milestone tagging |
|---|---|
| Alpha 1, IR | A validated instruction-effect table across supported operation families, independent SSA verification, inspectable typed expression/control nodes across the renderer, and forward/reverse mappings |
| Alpha 2, semantics | Independent native/emulator tests for flags, carry, shifts, partial writes, exceptions and supported vector/FP state. A result-width projection must remain explicit |
| Alpha 3, memory | Conservative indirect addresses, unknown-call barriers, initialized-byte and escaping-object models, symbolic alias tests and memory-effect proofs |
| Alpha 4, types | Ground truth for call-site signatures, candidate layouts, conflicts and recursion. Distinguish analyst input from constraints |
| Beta 1, control | Evaluate stripped discovery, indirect edges and jump tables against compiler/linker evidence. Test irreducible CFG fallback |
| Beta 2, decompiler | Typed renderer coverage, transactional editing and synchronized evidence navigation measured on large projects |
| RC 1, independent review | Freeze corpus and toolchain, repeat all audit routes on packaged binaries, measure cold/warm behavior, fuzzing, cancellation and deployment |
| 10.0 | Publish complete evidence, signed-artifact identity and limitations after acceptance. The 80% target applies to a preregistered subset |

## Build and integration decisions

Retain Capstone for decoding and separate validation of original instruction bytes. Zydis supplies an independent x86 decoder option. Neither decoder provides a complete execution semantics. Measure disagreements against original bytes and the platform toolchain before introducing a second bundled decoder. [Capstone](https://github.com/capstone-engine/capstone) · [Zydis](https://github.com/zyantific/zydis)

SLEIGH describes decoding and p-code operations over address spaces and varnodes. A prototype should translate one architecture into the existing evidence representation and count unsupported user operations. Binary Ninja documents expression-oriented LLIL, MLIL and HLIL and their different abstraction levels. Use those published concepts for comparison. No proprietary runtime was imported. [SLEIGH](https://ghidra.re/ghidra_docs/languages/html/sleigh.html) · [BNIL](https://docs.binary.ninja/dev/bnil-overview.html)

LLVM offers typed SSA and mature passes. Machine shifts, flags, fault behavior, pointer provenance and poison must be reconciled explicitly before applying those passes. Remill already lifts machine instructions to LLVM bitcode. A separate benchmark should measure its state representation, LLVM dependency footprint, Apple Silicon support and address mappings against the native path. [LLVM language reference](https://llvm.org/docs/LangRef.html) · [Remill](https://github.com/lifting-bits/remill)

VEX exposes low-level register and memory effects through the angr ecosystem. Evaluate it out of process on identical captures. Unicorn is suitable for reference execution with bounded mapped memory. Separate oracle availability from production coverage. Z3 remains the explicit proof backend and retains its existing observation model. [PyVEX](https://github.com/angr/pyvex) · [Unicorn](https://github.com/unicorn-engine/unicorn) · [Z3](https://github.com/Z3Prover/z3)

No new external runtime was integrated. Candidate license reviews must cover the exact upstream revision, transitive components and intended redistribution. Runtime and memory rankings among these alternatives have not been measured.

The upstream licensing inventory identifies Apache 2.0 for Ghidra and Remill, MIT for Zydis and Z3, BSD terms for Capstone, GPL terms for Unicorn, and GPL plus additional licensing material in the angr VEX mirror. The bundled notices and exact versions remain in the SBOM. LLVM packaging requires its project-specific exception and third-party notices to be reviewed. The proposed Ghidra and Remill integrations would require a new decoder-to-evidence adapter and benchmarks for initialization cost, per-function latency and footprint. [Ghidra](https://github.com/NationalSecurityAgency/ghidra) · [Remill](https://github.com/lifting-bits/remill) · [Zydis](https://github.com/zyantific/zydis) · [Z3](https://github.com/Z3Prover/z3) · [Capstone](https://github.com/capstone-engine/capstone) · [Unicorn](https://github.com/unicorn-engine/unicorn) · [VEX](https://github.com/angr/vex)

## Next reconstruction work from the measured failures

1. Add a typed, read-only memory input with explicit extent, permission, offset and byte order. Start with bounded ARM64 and AMD64 base-plus-scaled-index integer loads. Test the same source with overlapping objects, unaligned access, out-of-range addressing and unknown bounds. An unresolved address must prevent full reconstruction.
2. Extend memory SSA through joins and calls with explicit unknown writes. Validate each initialization and alias assumption against the source-owned read/write fixtures before allowing a memory simplification or a new proof.
3. Evaluate floating-point semantics independently of the integer lattice, including signed zero, NaNs and rounding modes, then model indirect calls only where the target and its effects have evidence. These classes each account for six declined variants in the current C suite.
4. Repeat evaluation on additional, source-separated programs. Keep the current stripped zlib dataset as a regression for the discovered boundary defect. Reserve new stripped images and compiler configurations for independent assessment.
