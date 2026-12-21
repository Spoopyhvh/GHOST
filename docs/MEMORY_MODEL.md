# Confined stack memory

GhostCore normalizes recognized frame accesses to entry-relative ranges. Overlapping integer stores in supported leaves use individual byte SSA variables. The order in which those variables reassemble values depends on endianness. Uninitialized reads, unresolved stack adjustments and escaping frames can make a reconstruction partial.

For each reachable stack read in a modeled function, GhostIntelligence follows the direct operand definitions of its instruction. Same-address synthetic phi and input nodes are excluded as consumers. A per-cell traversal follows memory phis to matching write effects. A single source yields a definite dependency in the modeled CFG, multiple sources yield possible dependencies. A missing source, mismatched cell/effect, malformed join, cycle, ambiguous definition identity or exhausted traversal budget yields unresolved. A set of addresses on an unresolved result contains observed candidates only. The shared traversal allowance is 32,768 stack operations per function analysis.

Compact mem evidence at a stack-read address pages these cells and their reaching write addresses. The workspace shows stack offsets, access widths and links to the corresponding instruction. General conditional memory, heap objects, external effects and symbolic aliases are outside this guarantee.

[Dependency traversal](../Sources/GhostIntelligence/behavior.mjs) · [Cross-ISA mutation and overlap tests](../tests/titan_memory_dependencies.mjs)
