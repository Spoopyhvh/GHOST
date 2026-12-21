# Register and confined-memory SSA

Every serialized definition has an id, instruction or block-entry address, variable, operation, operands, predecessor labels, carrier width and operation width. Input definitions denote a required entry value. Phi definitions carry ordered predecessor/value pairs, including an entry operand for applicable entry loops. Synthetic memory cells identify a confined slot or an individual byte relative to the entry stack pointer. Unresolved storage or paths can prevent SSA construction. Constants retain their projected width; unknown values have no asserted constant.

The on-demand SSA evidence validator reconstructs reachability and dominance from reported CFG edges. It checks definition identity, instruction writes, block membership, input origins, same-block definition order, dominance of non-phi operands, and predecessor-specific dominance and register/width compatibility at phi nodes. Invalid graphs yield a diagnostic in the targeted response. A structural success is scoped to the saved graph. Formal verdicts continue to depend on independent capture reanalysis.

SSA use edges and pseudocode definition IDs support navigation in both directions. Multiple memory origins remain visible after joins. A loop with an unresolved cycle cannot produce a definite last-writer assertion. Global memory, pointer escapes and interprocedural memory versions have no general SSA encoding here.

[Validator](../Sources/GhostIntelligence/validate-ssa.mjs) · [Regression](../tests/titan_ssa_validation.mjs) · [Memory model](MEMORY_MODEL.md)
