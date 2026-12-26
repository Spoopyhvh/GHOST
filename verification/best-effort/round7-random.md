# Round 7 random C comparisons

This is a development workload. The independent score remains separate. The new families are opt-in so the Round 6 matrix, workload and quick cases stay reproducible.

## Reproduction

Use Apple Silicon macOS with Rosetta, Clang and a built CLI. Run the two commands separately, using a fresh path for each `--keep` directory. The harness saves generated source, stripped images and recovered C for inspection. The standard matrix exits nonzero on wrong results or compilation errors.

```sh
python3 tests/ghidra_compare/abi_matrix.py --group random --seed 7200 --count 96 --jobs 2 --keep build/original-families >build/original-families.jsonl
python3 tests/ghidra_compare/abi_matrix.py --group random --paths --seed 8400 --count 96 --jobs 2 --keep build/paths >build/paths.jsonl
```

The original generator uses twelve families. [The new generator](../../tests/ghidra_compare/abi_paths.py) selects one of six families by seed modulo six, then varies operands, constants and control flow with a seed-local random stream. Each program exposes a `fuzz_SEED` entry point. Helper functions have distinct symbols and receive their own substitutions. For a one-case replay, append `--only ARCH LEVEL FUNCTION`. Keep the same batch to preserve addresses or use `--seed SEED --count 1` to remove other programs.

| Remainder | Family | Inputs and observations |
|---:|---|---|
| 0 | Switches | Dense and sparse keys, a default and exits from distinct arms |
| 1 | Nested structures | Arrays of paired narrow lanes and wide values, passed by value or by pointer, including aliasing row indices |
| 2 | Linked nodes | A finite chain or a back edge, a bounded traversal and observation after conditional writes |
| 3 | String scans | A bounded, zero-terminated byte buffer, early exits and conditional accumulation |
| 4 | Longer calls | Three to five helper links, argument permutations, tail calls and values live across calls |
| 5 | Multiple returns | Several source exits returning two words, with both consumed by a direct caller |

The families use unsigned arithmetic and bounded shifts. Pointers stay within live local objects. Linked traversals take at most 15 steps. Every scanned string has a sentinel and no generated code reads structure padding. Compiler optimization can merge return paths or replace a switch with branches. The source shapes alone do not establish machine-code coverage.

Each run compares the native original at O0 and O2 before substitutions, also checking O1 and Os, separately for ARM64 and x86-64. A match requires a positive call count, a clean exit and identical output with just one function replaced. Each program sees 112 deterministic input sets per image. Unsupported operations and missing bodies stay outside the match count.

## Original-family seeds 7200–7295

The 96 programs and 56 helpers produced 1,216 builds on `b115f8d`. There were 1,130 matches, 44 wrong results and 42 unsupported builds. All 44 differences reproduced twice in isolated executions. They trace to four two-word aggregate seeds, 7232, 7256, 7268 and 7292.

| First result | Builds | Explanation |
|---|---:|---|
| Modeled producer | 20 | Missing high word in ARM64 O0 and all four x86-64 builds of each helper. The modeled label was incorrect. With the Part A CLI these helpers were partial and all 20 matched. |
| Partial caller | 24 | At O1, O2 and Os on both targets the unverified local call correctly printed two results. The replay adapter lost the second one when a conditional select intervened. |

The second failure reduces to this two-function C example. The seed workload supplies unsigned 64-bit inputs.

```c
#include <stdint.h>
typedef uint64_t Word;
typedef struct { Word a, b; } Pair;
__attribute__((noinline)) Pair aux_7232(Pair v, Word t) {
    return (Pair){ v.b + t, v.a + t };
}
__attribute__((noinline)) Word fuzz_7232(Word a, Word b, Word c) {
    Pair v = aux_7232((Pair){c, a}, b);
    return (v.a ^ v.b) + ((uint8_t)c != (uint8_t)a ? b + 7 : c ^ a);
}
```

The x86-64 O2 original-family image has a call at `0x100001b2c`, a conditional select at `0x100001b3e` and the XOR of rax and rdx at `0x100001b42`. The adapter's scan for result consumers treated the colon in the conditional expression as a block label. Restricting that barrier to a terminal label colon preserved the pair. The reduced program reproduced all six optimized caller failures twice in isolation. A scratch trial with this single adapter change fixed those six and, together with Part A, all 44 original failures on the original images. The [integrated replay](#final-trial-replay-at-7ad18e1) below repeats the entire batch.

## Original program checks

Both 96-program batches also ran as standalone translation units under Clang's undefined behavior sanitizer with immediate termination on an error. Each entry point saw 512 input sets. Outputs agreed across ARM64 and x86-64 at O0 and O2, with no sanitizer findings in 393,216 entry-point executions. These checks cover the tested inputs only.

## New families at the Part A checkpoint

This snapshot used the Part A CLI with SHA-256 `cac5bc1aeb9cee251d436ec1d0af70225a2810e02a5ff68513ccb02b46442a11`, the `b115f8d` adapter and the generator at `c6b1731`. The 96 generated entry points and 123 helpers produced 1,752 builds. All 158 modeled functions matched. All 102 wrong results were in partial functions and gave different output twice more, one substitution at a time, with a clean exit in all 204 isolated runs. The 48 adapter refusals reproduced on a separate compilation attempt each.

| Family | Builds | Matches | Wrong | Adapter refused | Unsupported |
|---|---:|---:|---:|---:|---:|
| Switch | 128 | 58 | 0 | 0 | 70 |
| Nested | 256 | 220 | 36 | 0 | 0 |
| Linked | 256 | 250 | 0 | 0 | 6 |
| String | 256 | 240 | 0 | 0 | 16 |
| Chain | 600 | 600 | 0 | 0 | 0 |
| Returns | 256 | 142 | 66 | 48 | 0 |
| **Total** | **1,752** | **1,510** | **102** | **48** | **92** |

Seventy switch builds still contain `__jump`. This workload does not establish complete table bounds or targets. The 22 other unsupported cases are in the linked and string families.

### System V stack objects, 36 wrong

**Engine omission on unverified calls.** The affected callers are `fuzz_SEED` for 8401, 8413, 8419, 8437, 8455, 8467, 8473, 8485 and 8491 at all four x86-64 levels. Each copies a by-value structure into the outgoing stack area. All 36 call records list zero stack arguments. The helper reads the structure through an address derived from the frame. The following reduction reproduced the problem twice at every x86-64 optimization level.

```c
#include <stdint.h>
typedef uint64_t Word;
typedef struct { Word v[4]; } Record;
__attribute__((noinline)) Word aux_8401(Record rec, Word j) {
    Record *p = &rec;
    return p->v[j & 3];
}
__attribute__((noinline)) Word fuzz_8401(Word a, Word b, Word c) {
    Record t = {{a, b, c, a + b}};
    return aux_8401(t, a) ^ b;
}
```

At O0 this reduces to `lea rax, [rbp + 0x10]`, then a pointer spill and indexed load. The LEA handler in `CalleeEntry.hpp` sets general stack evidence but does not set `firstStack`. At O2 the reduced load is `[rbp + rdi*8 + 0x10]`. The unreduced O2 helper also computes row-dependent addresses, including `[rbp + rdx + 0x18]`. The existing constant-offset check cannot prove the indexed range. The caller has free argument registers, so the System V aggregate rule requires first-slot evidence. In a scratch diagnostic, supplying exactly the stack words dictated by each known fixture changed all 36 outcomes and all four reductions to matches. The diagnostic uses source knowledge unavailable to the decompiler. Never infer aggregate extent from an arbitrary indexed frame access.

### System V register pairs, 66 wrong

**Adapter output loss, 48 builds.** Each `aux_SEED` for seeds 8405 through 8495 in steps of six failed at x86-64 O1, O2 and Os. These functions contain conditional branches. Sixteen have one return instruction, 28 have two and four have three. The low-word `return rax;` lines were individually modeled and correct. The partial bodies also compute rdx or carry its incoming value through an exit. The adapter's straight-line scalar return scan did not deliver that register at the ABI boundary. A diagnostic that returned the actual printed rdx alongside rax at every exit matched all 48. Any general implementation must verify a defined value on every path and stop on unknown clobbers.

**Engine input omission, 18 builds.** The affected `fuzz_SEED` callers are 8417, 8423, 8435, 8471, 8477 and 8483 at x86-64 O1, O2 and Os. At the unverified call all 18 list rdi and rsi as the only inputs. None writes rdx before the call. In the O2 image `fuzz_8423` swaps the first two arguments and calls `aux_8423` at `0x10000275d`. The callee may return the incoming rdx unchanged at `0x100002732`. Other paths read rdx at `0x100002719` or dl at `0x10000271e`. The first conditional branch at `0x10000270a` precedes the reads. The caller consumes rdx at `0x100002762` and rax at `0x100002766`. Supplying rdx as an input in a scratch copy of each call produced 18 matches. Capturing a second output alone does not fix a missing input.

The following reduction reproduces both x86-64 failures at O1, O2 and Os. Each failed twice more in isolation. Replacing the caller and the helper separately distinguishes the lost input and lost output.

```c
#include <stdint.h>
typedef uint64_t Word;
typedef struct { Word lo, hi; } Pair;
__attribute__((noinline)) Pair helper(Word x, Word y, Word z) {
    if (!x) return (Pair){y, z};
    if (x < y) return (Pair){x + 7, z ^ y};
    return (Pair){z ^ y, x ^ 7};
}
__attribute__((noinline)) Word caller(Word a, Word b, Word c) {
    Pair p = helper(b, a, c);
    return p.lo ^ (3 * p.hi);
}
```

### Apple ARM64 register pairs, 48 refusals

The same 16 helpers at O1, O2 and Os have straight-line code and a single inferred extra output, x1. For example, O2 `aux_8405` uses TST at `0x100000af8` followed by two conditional selects. The existing leaf bridge checks a narrow set of flag producers and consumers and refuses to compile these cases. The inferred x1 is supported by a write at `0x100000b24` and a caller read at `0x100000b44`. A refusal protects against accidental scalar-only replay. It does not constitute an executable match.

All scratch diagnostics above change one effect per function under test. None contributes to the measured totals.

## Final trial replay at `7ad18e1`

Both commands ran again with the trial CLI and integrated replay adapter, using seven workers. Every substitution was rebuilt. All 358 modeled cases matched. Each remaining wrong result reproduced twice more in isolation with a clean exit and different output. The [failure list](native-round7-random-failures.csv) identifies the seeds, addresses, optimization levels, confidence and omitted inputs. The opt-in control-flow run continues to exit nonzero. The subsequent adapter change in `9afd7a4` is gated on the ARM64 Darwin stack-probe import. None of the eight ARM64 random images imports it.

| Seeds | Builds | Matches | Wrong | Compile failures | Unsupported |
|---|---:|---:|---:|---:|---:|
| 7200–7295 | 1,216 | 1,174 | 0 | 0 | 42 |
| 8400–8495 | 1,752 | 1,606 | 54 | 0 | 92 |
| Total | 2,968 | 2,780 | 54 | 0 | 134 |

Part A corrected the original 20 modeled producers. The adapter now keeps both call results through a conditional expression. For a call-free x86-64 function with an initialized high word it publishes that word at each scalar exit. For an ARM64 leaf with only x1 as an inferred extra output it requires a supported pair return or refuses. [Pair controls](../../tests/ghidra_compare/test_pair_paths.py) change the printed high word on both targets and check that the comparison detects the change. These repairs accounted for the 24 callers, 48 System V producers and 48 ARM64 refusals above.

The two remaining groups are omissions by the engine at unverified System V calls. Conclusive recovery needs bounds on the accessed stack object in 36 builds and register use across control-flow splits in 18. Both problems already occur with the Part A CLI. No argument was injected into the scored adapter. A useful next test would pair each reduction with a caller whose callee overwrites the register or addresses a local array instead. Such controls should reject spurious inputs before expanding callee analysis.
