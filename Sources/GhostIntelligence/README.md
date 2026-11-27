# GhostIntelligence and GhostFlow

GhostIntelligence summarizes a saved native function interval using GhostCore's instruction, CFG, IR and SSA records. The function package includes observed input carriers, typed return projections, referenced addresses, direct call sites, local stack operations and decoded arithmetic sites. Each observation carries an instruction address and evidence classification. The observed direct branch complexity is one plus the number of excess reachable successors in the saved CFG. It describes recorded control flow and can omit unresolved transfers.

## Follow a value

Start with a function's address and call ghost_analyze_function_behavior using the outputs view. A modeled return lists direct SSA input influences and possible control influences. To inspect a value, take its ID from ghost_get_ssa and pass an anchor with kind definition and that ID to ghost_trace_dataflow_forward or ghost_trace_dataflow_backward. To start at a modeled instruction, use an anchor with kind instruction and the hexadecimal address.

The data mode follows modeled operand dependencies. The all mode also follows dependencies derived from observed successor and immediate postdominator relationships. Each phi input retains its predecessor in ghost_get_dependency_graph. A branch may influence which phi input reaches a return even when the return has no direct data dependence on the branch condition. Such evidence is marked possible-control. GhostCore does not establish path feasibility.

On the ARM64 joins fixture, the return of _choose uses the incoming w1 value and chooses between two constants using w0. A data-only backward slice reaches in_w1. A backward slice including control edges also reaches in_w0. The app's dependency graph displays observed scalar definition-use edges. Selecting a node changes the local slice and its address can be opened in the native workbench.

## Scope

The memory tool reports promoted stack-slot reads and writes, immediate reaching definitions, decoded address references and opaque operations. Address references alone do not establish a load or store. General aliasing, call transitivity, external effects and native purity remain unresolved. Legacy snapshots and unmodeled functions can return decoded observations without a scalar dependency graph.

Tool pages support up to 128 rows. Graph construction stops at 4,096 SSA definitions or 32,768 edges. Bidirectional analysis handles loop-carried cycles and reports interrupted traversal when its work budget is reached. The native overview focuses on up to 64 visible nodes and four steps from the selection.

Run `node tests/intelligence.mjs` from the repository root after building the fixture artifacts.
