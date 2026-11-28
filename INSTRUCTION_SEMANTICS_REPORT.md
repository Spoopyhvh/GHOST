# Native integer semantics

| Architecture | Newly reconstructed forms | Differential evidence |
|---|---|---|
| ARM64 | W/X shifted-register ADD, SUB, AND, ORR and EOR with bounded LSL/LSR. Extended ADD/SUB with SXTW/UXTW. UBFX and UMADDL/UMSUBL | 54 generated routines, 6,102 original vs recompiled comparisons, boundary and pseudorandom operands, UBSan traps enabled |
| x86-64 | Register MOVZX from supported low-byte, high-byte and 16-bit lanes to 32/64-bit destinations | 800 original vs recompiled comparisons under Rosetta, plus unsupported memory-source coverage |

A W-result zero-extends where the surrounding model observes the full X register. Extended-register modifiers apply before shifting and widened products use the low words of both multiplicands. High-byte extraction must select bits 8 through 15. Flag-setting shifted forms outside the supported subset decline. The historical shifted-add refusal now includes an independent executable oracle for its original bytes and a neighboring unsupported arithmetic-right shift. New decompiler operations outside the proof allowlist decline explicit proofs even when constant-folded.

The instruction inventory counts reachable rows of IR from actual compiled functions. It does not estimate the percentage of the entire ISA covered. The zlib benchmark counts decode agreement independently of lifting.

[ARM64 test](tests/titan_arm_shifted.py) · [x86-64 test](tests/titan_x86_movzx.py) · [Corpus coverage](DECOMPILER_COVERAGE_REPORT.md)

### Scalar execution boundaries

The C renderer supports a larger instruction set than the concrete GhostEMU scalar interpreter and the finite-domain GhostSYM explorer. Both entry points validate reachable operations before execution. On the new shifted-register, extended-register, unsigned field extraction and widening multiply operations, the CLIs exit with an unsupported-operation diagnostic. The flow evidence records each original operation and leaves the constant unknown for a variable expression. The regression exercises every new opcode through compiled machine-code fixtures, checks x86 MOVZX separately, and verifies four successful control executions. Observed totals were 36 explicit refusals and four expected control results. [Runtime boundary regression](tests/titan_runtime_boundaries.mjs)
