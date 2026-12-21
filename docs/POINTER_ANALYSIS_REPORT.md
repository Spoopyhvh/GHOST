# Pointer and alias evidence

Titan compares concrete half-open byte intervals within one normalized entry stack frame. Two accesses can have identical ranges, overlap by a measured number of bytes or be disjoint. These relations describe addresses within a single activation. Whether a given write reaches a later read depends on the CFG and memory SSA. The two queries therefore return different evidence. The alias reference accepts an instruction address in a modeled function and returns a paged list of the other frame accesses.

Both architectures' independently assembled conditional-write fixtures exercise an eight-byte write, a four-byte overlapping write and an eight-byte read. The tests compare the measured overlap to the actual access widths and check per-byte reaching stores. The straight-line field observations for non-stack base registers are described in the structure report. General points-to sets, heap lifetime, unrelated pointer disjointness, escape analysis and cross-function provenance remain unresolved. Pointer accuracy outside these measured categories has no estimate.

[Range comparison](../Sources/GhostIntelligence/stack-ranges.mjs) · [Memory regression](../tests/titan_memory_dependencies.mjs) · [Structure observations](STRUCTURE_RECOVERY_REPORT.md)
