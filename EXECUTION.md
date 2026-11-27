# GhostEMU, GhostSYM and GhostProof

## Two execution models

GhostEMU retains its local scalar IR interpreter. The separate Unicorn lab runs the exact machine code of fixtures/emulation_lab.S for ARM64 and x86-64. It has an RX text page, RW stack and scratch pages, and an explicit return sentinel. Each step records the guest PC, changed registers and observed memory accesses. Breakpoints stop before an instruction. Watchpoints report after an access in the requested mapped region. The local test API saves CPU context and the two writable pages for deterministic replay.

~~~sh
scripts/install-emulation-lab.sh
dist/GhostEMULab arm64 0x1 0x2
dist/GhostEMULab x86_64 0x1 0x2 --watch scratch
GHOST_TEST_EMULATION_LAB=1 scripts/lab.sh
~~~

The lab accepts only the two bundled instruction streams. It models neither a guest OS nor arbitrary executable loading. Unicorn is an optional separately installed GPLv2 dependency. It is excluded from the distributed app. The managed development sandbox denies the JIT mappings Unicorn needs. The verification run used an approved local process for the fixed fixtures. No system settings changed. [Unicorn backend and license](https://github.com/unicorn-engine/unicorn)

## Pure scalar formal analysis

The Z3 package runs locally and is pinned in the lockfile. A specification supplies 8, 16, 32 or 64-bit values, up to eight named inputs and optional predicates. Expressions are JSON arrays such as ["add", "x", "0x1"]. Arithmetic is modulo the selected width. Select signed or unsigned predicates explicitly. A counterexample includes exact hex input and output values. Inconsistent input assumptions yield an inconclusive result with a diagnostic.

~~~sh
dist/GhostProof compare fixtures/proof/distributivity.json
dist/GhostSYM --smt fixtures/proof/signedness.json
~~~

GhostSYM explores explicitly authored decision trees by depth or breadth. It checks path constraints incrementally and reports feasible leaves, pruned branches, solver unknowns and unexplored roots. Search limits apply to expression size, query count and each solver check. Completion concerns only that decision tree and its stated assumptions.

GhostMCP exposes those pure computations plus a straight-line native proof adapter. The latter compares modeled return values from two approved snapshots, with the caller supplying the input carriers in positional order. Proof evidence includes the contributing SSA definition addresses. Calls, pointer effects and general control flow are outside the native translation subset. [Z3 maintained bindings](https://github.com/Z3Prover/z3/blob/master/src/api/js/PUBLISHED_README.md)

## Static guest image plans

GhostVM previews virtual layout from the captured snapshot's Mach-O segments, ELF PT_LOAD program headers, and PE or raw sections. It checks file and address bounds, alignment, page conflicts, and write/execute overlap. A range may translate to file bytes, zero fill, mixed backing, a blocked region, or outside the image. Fat file offsets refer to the full captured object. Plans record counts of imports and relocations requiring additional work. They do not allocate guest memory or apply relocations. Local commands are GhostVM map PROJECT and GhostVM address PROJECT VA LENGTH. Both corresponding MCP reads require the current project grant.

GhostProof compare-memory and the native Memory Proof inspector compare explicit finite-array models with Z3 and independently replay concrete witnesses in the supported expression model. See [symbolic memory schema and bounds](SYMBOLIC_MEMORY.md).
