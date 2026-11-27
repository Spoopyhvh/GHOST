# GHOST 2.0 engineering plan

The baseline is the existing 0.1.0 release. Local engine, stdio, authenticated HTTP, permissions, legacy initialization, Codex discovery and signature checks passed. The original source and fixture report are archived in dist/baseline.

1. Build a second, bounded whole-function pipeline alongside the existing lift. Accept control conditions only when operand widths and branch semantics are known. Use explicit unresolved records for other instructions.
2. Compute immediate dominators and postdominators on the observed graph, liveness, loop backedges and source-addressed SSA definitions and uses. Check a diamond, a backedge and a partial function.
3. Emit C for fully modeled integer functions and compare its output against trusted, source-built fixtures. Preserve partial disassembly and existing tool contracts for older snapshots.
4. Add paginated read-only analysis tools and synchronized navigation. Verify grants, client discovery and both transports with the existing tests extended to the new surface.
5. Measure CLI time on the original fixture and capped raw input, enforce work limits, rebuild and verify signatures. Record unsupported operations and deferred phases in the release report.

## Audit findings and acceptance record

| Baseline finding | Acceptance check for this cycle | Evidence |
|---|---|---|
| Block entry cleared all register facts | Distinct reaching definitions on both sides of a join, including an iteration-carried value | SSA predecessor and use-chain checks in tests/semantics.py |
| Legacy decoder facts could imply a false flag dependency or unresolved relocation target | Register-test branches omit NZCV and pending relocation operands remain visible without a direct destination | Native instruction regressions and encoded resolution field |
| Source-level meaning could drift from printed pseudocode | Compile the emitted integer code and compare its return with trusted source and independent arithmetic expectations | tests/semantics.py and tests/corpus.py |
| A new analysis schema could invalidate project IDs or accidentally share private inputs | Read a real schema-1 report, upgrade it in place, preserve edits and revocation, isolate nondefault budgets | tests/compat.mjs |
| Repeated saves always invoked the full decoder | Measure five repeat imports of the same 8,192-instruction snapshot with identical engine revision and budget | dist/baseline/before-cache.json and dist/import-benchmark.json |
| Debug evidence and comparisons lacked independent ground truth | Match dSYM UUIDs, recover known field offsets, distinguish a NOP insertion from a changed constant across two builds | tests/corpus.py and tests/protocol.mjs |
| New tools could bypass the existing grants | Invoke every advertised read tool through both transports and retest live withdrawal, emergency disable and the write gates | tests/protocol.mjs and tests/permissions.mjs |

The initial acceptance path is retained. General memory typing, jump-table recovery, interprocedural propagation, full DWARF and a complete UI interaction matrix remain future milestones. See the implementation report for the host, actual outcomes, coverage and timing.
