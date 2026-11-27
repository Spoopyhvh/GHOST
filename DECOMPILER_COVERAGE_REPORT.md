# Native decompiler coverage

The unchanged Operation Integrity evaluation built five owned C functions for Apple ARM64 and x86-64 at O0, O1 and O2. The 8.1 tag reconstructed 5 of 30 builds. Operation Ascension reconstructs 20. All 1,280 tested inputs for those twenty agreed with the original compiled machine functions and the independent arithmetic oracle. No modeled build failed a comparison. Ten remain partial with no whole-function statements.

| Unchanged evaluation | GHOST 8.1 | GHOST 9.0 |
|---|---:|---:|
| Correct whole-function reconstruction in the tested domain | 5 / 30 | 20 / 30 |
| Partial | 25 / 30 | 10 / 30 |
| Matching native, reconstructed and oracle results | 320 | 1,280 |
| Observed incorrect whole-function outputs | 0 | 0 |

On the prior baseline, 14 of 25 partial cases first reported a missing flag source, eight first reported an unsupported instruction and three first reported an incomplete frame. These are first-diagnostic counts. Some variants contain multiple blockers. Prioritize the high-frequency flag and compiler stack operand families. Preserve unresolved control transfers and arbitrary memory effects. [Original diagnostic inventory](dist/v90/baseline/native-blockers.json) · [Candidate outcomes](dist/v90/native-flow.json)

## Every partial build in 8.1

| ISA | Optimization | Function | Blocking machine operations in 8.1 | 9.0 outcome |
|---|---:|---|---|---|
| arm64 | 0 | exchange_mix | SUBS with a live arithmetic destination | Modeled, 64 inputs |
| arm64 | 0 | early | SUBS feeding B.HS and local-frame promotion | Modeled, 64 inputs |
| arm64 | 0 | exits | SUBS feeding B.HS/B.NE and multiple loop exits | Modeled, 64 inputs |
| arm64 | 0 | recursive | STP/LDP and X29 frame accesses, BL and preserved link register | Partial |
| arm64 | 0 | alias_pair | Explicit stack pointer spills plus aliased pointer reads/writes through register addresses | Partial |
| x86_64 | 0 | exchange_mix | Local RBP operand forms for XOR | Modeled, 64 inputs |
| x86_64 | 0 | early | Memory-source CMP, SUB and XOR, immediate CMP | Modeled, 64 inputs |
| x86_64 | 0 | exits | Immediate MOV/CMP to local stack and memory-source XOR/CMP | Modeled, 64 inputs |
| x86_64 | 0 | recursive | Explicit RSP adjustments, local arithmetic and recursive CALL | Partial |
| x86_64 | 0 | alias_pair | Explicit stack pointer spills plus aliased pointer reads/writes through register addresses | Partial |
| arm64 | 1 | early | CSEL consuming 32-bit comparison flags | Modeled, 64 inputs |
| arm64 | 1 | exits | ANDS producing flags, unsigned CSEL and multiple exits | Modeled, 64 inputs |
| arm64 | 1 | alias_pair | aliased pointer reads/writes through register addresses | Partial |
| x86_64 | 1 | early | Unsigned branch consuming flags from SUB | Modeled, 64 inputs |
| x86_64 | 1 | exits | AND/TEST flags, SETE, partial byte OR and CMOVB | Modeled, 64 inputs |
| x86_64 | 1 | recursive | Loop-form SUB feeding JB/JAE | Modeled, 64 inputs |
| x86_64 | 1 | alias_pair | aliased pointer reads/writes through register addresses | Partial |
| arm64 | 2 | early | CSEL consuming 32-bit comparison flags | Modeled, 64 inputs |
| arm64 | 2 | exits | ANDS producing flags, unsigned CSEL and multiple exits | Modeled, 64 inputs |
| arm64 | 2 | recursive | Vectorized NEON operations and unresolved object relocations | Partial |
| arm64 | 2 | alias_pair | aliased pointer reads/writes through register addresses | Partial |
| x86_64 | 2 | early | Unsigned branch consuming flags from SUB | Modeled, 64 inputs |
| x86_64 | 2 | exits | AND/TEST flags, SETE, partial byte OR and CMOVB | Modeled, 64 inputs |
| x86_64 | 2 | recursive | Vectorized SSE operations and unresolved object relocations | Partial |
| x86_64 | 2 | alias_pair | aliased pointer reads/writes through register addresses | Partial |


## Additional independent evaluation

A separate C-source corpus contains seven programs at three optimization levels on both architectures. Both engines analyzed byte-identical machine code for all 42 variants. GHOST 8.1 reconstructed two variants, and GHOST 9.0 reconstructed eleven. The 31 remaining variants report partial. The modeled variants represent nine distinct instruction bodies on the candidate versus one on the baseline. UBSan-trap instrumented reconstructions agreed on all 3,179 checked values for the candidate and 578 for the baseline. Each run also checked 12,138 original machine results against Python formulas. Nested loop and early-return cases gained coverage. Pointer reads, floating point, indirect calls and mixed byte/halfword narrowing remain partial in this corpus. [Separate corpus and test](tests/ascension_holdout_c.py) · [Candidate data](dist/v90/independent-native-c.json)

The owned assembly holdout covers 14 modeled functions across the two ISAs, two intentionally unresolved reads, and boundary samples with carry, signed overflow, mixed flag widths, byte-register writes and conditional overlapping stack stores. Both recovered and original functions agreed with independent formulas. The tests use fixed input products. These results measure test coverage rather than the probability of correctness on arbitrary code. [Executable oracle](tests/ascension_native.py) · [Machine results](dist/v90/native-heldout.json)

## Model boundaries

The lifter separates each condition's reaching producer and width from its destination, including a 32-bit comparison selecting a 64-bit value. Logical flag producers use the relevant Arm or x86 carry convention. An ambiguous set of reaching producers stays unresolved. X86 SETcc and low-byte OR preserve the upper register bits unless all reachable uses before a full overwrite read only the byte. The standalone scalar interpreter implements the corresponding normalized effects and rejects unrecognized metadata. Observed closed direct graphs can fall back to executable labels for overlapping control regions.

Closed leaf stack accesses can consume typed local slot SSA. A proven overlap switches the confined frame to byte SSA with at most 256 byte locations. The IR records data endianness, accessed width, frame-relative location and machine address. Separate SSA phi nodes model incoming bytes at direct-flow joins. Uninitialized loads and uncertain stack arithmetic effects remain partial. External pointer aliasing, globals, arbitrary pointer arithmetic, ABI stack arguments, general calls and recursive frames, FP/SIMD and indirect targets require additional models. Input names describe observed register carriers. They carry no inferred source structure. User type and signature annotations retain their local author attribution. [Formal proof checks](FORMAL_PROOF_SOUNDNESS.md)

Run `python3 tests/audit_native_flow.py`, `python3 tests/ascension_native.py`, `python3 tests/audit_native_cfg.py` and `python3 tests/ascension_holdout_c.py` after building. Use GHOST_TEST_CLI for the detached 8.1 comparison. Architecture tests execute only repository-owned source fixtures. The x86-64 comparisons use Rosetta on this Apple Silicon host.
