# GhostEMU, GhostSYM and GhostProof

In 8.1 the fixed LLDB workflow completed in an authorized shell on macOS 27.2.1. Both Unicorn labs now scope snapshots to their creator and preserve lifetime execution budgets on replay. See [Independent audit](INDEPENDENT_AUDIT_REPORT.md).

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

## Executable-backed guest fixture

Build the checkout and install the optional local Unicorn dependency with scripts/install-emulation-lab.sh. The new run compiles and maps the repository-pinned freestanding Mach-O fixture. Its typed three arguments initialize guest-owned array and structure data. Use the example below with normal local JIT permissions.

~~~sh
scripts/run-guest-image-lab.sh arm64 0x3 0x7 0x11 --replay
scripts/run-guest-image-lab.sh x86_64 0x3 0x7 0x11 --optimization O0 --replay
.deps/bin/python -I tests/emulation_image.py
~~~

The map records file-backed data and zero fill. Session state uses the ARM64 or SysV x86-64 calling convention, stacks and bounded heap allocations separate from the image, and protected pages. Traces, registers, memory reads, breakpoints, watchpoints and snapshot replay are constrained to this lab. The guest can use its emulated memory and emulated instructions. Arbitrary snapshots, guest host services and relocation application remain outside this release.

## LLDB development fixture

The local harness requires explicit launch permission and Apple Command Line Tools. It compiles only the repository's fixed debug fixture and records the actual LLDB command/event sequence and diagnostic checks.

~~~sh
python3 -I Sources/GhostTrace/fixture.py --launch-fixture
~~~

An earlier 8.x recording reached only the breakpoint definition because the managed environment refused to pause the process. With ordinary local debug authorization (9.0 and the 9.1 audit rerun) the script reached the breakpoint and watchpoint (observed value 22 for input 5), stepped and exited with status 0. The harness changes no system debugger authorization settings. [Apple LLDB tutorial](https://lldb.llvm.org/use/tutorial.html)

### Operation Integrity debugging verification

Run `python3 -I Sources/GhostTrace/fixture.py --launch-fixture` from an authorized local development terminal with Apple's Command Line Tools. It builds the repository's own source in a temporary directory and launches it under system LLDB. In the managed audit environment the launch failed. The identical command with explicit local-debug authorization reached the breakpoint and watchpoint, inspected the target and exited with status zero. No additional configuration change was needed on this host. A failure on a different host needs its own diagnostic. Apple documents the relation between debugger authorization and target development signing. The native GHOST app was not granted a debugger entitlement for this test. [Observed run](../dist/v81/lldb-authorized.json) · [Apple debugger entitlements](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.cs.debugger)
