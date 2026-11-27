# GhostMCP tool reference

Each read call takes an approved snapshot ID when the result concerns a project. Copy the ID from ghost_list_projects. Addresses use 0x-prefixed hexadecimal strings of at most 16 digits. Approval, registry location and local import paths belong to the local application or project manager.

Paginated tools accept an offset and a limit. By default they return up to 64 items. The maximum limit is 256. Use the returned next offset to continue. A CFG page includes the outgoing edges of its nodes, so an edge can refer to a destination on a later page. A function address parameter identifies its start. Disassembly uses a half-open address interval.

Successful responses contain a provenance field and a data object in structuredContent, with the same JSON in text content. Tool failures set isError. Schema and protocol failures can be returned by the SDK before a handler runs. Binary-derived fields and annotations are untrusted display data.

| Tool | Input fields | Result or action |
|---|---|---|
| `ghost_add_comment` | project, address, text | Set a project-only comment at an instruction address |
| `ghost_analyze_function_behavior` | project, address, offset?, limit?, view? | Return an evidence-backed function package with modeled inputs, return influences, operations, effects and observed CFG metrics. |
| `ghost_assign_type` | project, address, variable, type | Annotate one modeled scalar register or stack slot. |
| `ghost_atlas_find_similar_functions` | project, address, offset?, limit? | Find indexed byte or modeled scalar fingerprints within the same architecture |
| `ghost_atlas_search` | prefix, offset?, limit? | Search indexed native function names by prefix across approved projects |
| `ghost_compare_binaries` | project, other, offset?, limit? | Compare header summaries and function names in two approved snapshots |
| `ghost_create_bookmark` | project, address, text | Set a project-only bookmark at an instruction address |
| `ghost_decompile` | project, address, offset?, limit? | Read experimental C-like statements with source addresses and IR operations |
| `ghost_disassemble` | project, address, end?, traversal?, offset?, limit? | Read instructions in a half-open virtual address interval |
| `ghost_export_report` | project, offset?, limit? | Export a paged function inventory and deterministic summary |
| `ghost_get_analysis_confidence` | project, address | Describe function-start evidence, modeled operations and omissions. |
| `ghost_get_analysis_provenance` | project, address | Identify snapshot schema, function evidence, decoder and instruction coverage. |
| `ghost_get_analysis_summary` | project | Count observed structures and instructions |
| `ghost_get_binary_info` | project, offset?, limit? | Inspect executable header and linked libraries |
| `ghost_get_call_graph` | project, offset?, limit? | Page direct call sites and their containing functions |
| `ghost_get_cfg` | project, address, offset?, limit? | Page basic blocks with outgoing intraprocedural edges |
| `ghost_get_dataflow` | project, address, offset?, limit?, view? | Page block liveness or definition-use edges. |
| `ghost_get_debug_info` | project, view?, offset?, limit? | Return selected Mach-O UUID, observed debug sections and attached line count. |
| `ghost_get_decompilation_diagnostics` | project, address, offset?, limit? | Page reasons the whole-function model is incomplete. |
| `ghost_get_dependency_graph` | project, address, offset?, limit?, mode? | Page typed model edges between SSA values and instruction sites, with phi predecessor evidence. |
| `ghost_get_dominators` | project, address, offset?, limit? | Page immediate dominator and postdominator parents on observed intraprocedural edges. |
| `ghost_get_evidence` | project, evidenceId | Read a shared observation and its separately attributed current annotation. |
| `ghost_get_evidence_history` | project, evidenceId, offset?, limit? | Page the local revision history of a currently shared evidence record. |
| `ghost_get_extension_info` | None | Describe the local declarative report extension API |
| `ghost_get_function` | project, address | Inspect a function and its annotations |
| `ghost_get_function_diff` | project, address, offset?, limit?, other, otherAddress, view? | Compare instruction bytes or pseudocode by ordinal within two explicitly selected functions. |
| `ghost_get_function_fingerprint` | project, address | Return the interval SHA-256 and any normalized scalar-CFG digest. |
| `ghost_get_function_signature` | project, address, offset?, limit? | Return observed input carriers and return projection with any user declaration. |
| `ghost_get_indirect_branches` | project, address, offset?, limit? | Page decoded calls and jumps with an unresolved register or memory target. |
| `ghost_get_inferred_types` | project, address, offset?, limit? | Page width and storage evidence with user-assigned type annotations. |
| `ghost_get_instruction` | project, address | Read one decoded instruction |
| `ghost_get_investigation_report` | project, investigationId, offset?, limit? | Read a shared investigation with attributed hypotheses, visible evidence links, checkpoint headers, and progress. |
| `ghost_get_ir` | project, address, offset?, limit? | Page source-addressed operations and explicit unresolved instructions. |
| `ghost_get_loop_analysis` | project, address, offset?, limit?, view? | Page natural loops or strongly connected components on the observed CFG. |
| `ghost_get_memory_dependencies` | project, address, offset?, limit? | Page promoted stack-slot accesses and reaching definitions, observed address references and unmodeled effects. |
| `ghost_get_native_metadata` | project, offset?, limit?, view? | Page observed Mach-O metadata sections, Objective-C name pools or linkedit descriptors. |
| `ghost_get_privacy_status` | None | Describe Ghost analysis telemetry and project approval |
| `ghost_get_source_mapping` | project, address, offset?, limit? | Read UUID-matched DWARF source intervals containing a virtual address. |
| `ghost_get_ssa` | project, address, offset?, limit? | Page versioned scalar definitions, phi inputs and exact constants. Full-width constants use hexadecimal strings. |
| `ghost_get_status` | None | Inspect engine and transport capabilities |
| `ghost_get_variable_references` | project, address, offset?, limit?, variable | Find reads of SSA definitions for one exact register or stack-slot name. |
| `ghost_get_xrefs` | project, address, direction?, offset?, limit? | Find direct control references |
| `ghost_language_get_info` | project, offset?, limit? | Inspect JavaScript or WebAssembly reader metadata and diagnostics |
| `ghost_language_get_records` | project, offset?, limit?, view, functionId? | Page supported static language evidence with source or module offsets |
| `ghost_language_list_functions` | project, offset?, limit? | Page static JavaScript functions or WebAssembly function declarations |
| `ghost_list_architectures` | project, offset?, limit? | List architectures in the selected snapshot |
| `ghost_list_evidence` | project, offset?, limit?, query? | Page shared evidence and search its current annotations by literal substring. |
| `ghost_list_exports` | project, offset?, limit? | List export symbols |
| `ghost_list_functions` | project, offset?, limit? | Enumerate inferred function intervals and provenance |
| `ghost_list_imports` | project, offset?, limit? | List import symbols |
| `ghost_list_investigations` | project, offset?, limit? | Page investigations explicitly shared from the selected project. |
| `ghost_list_projects` | offset?, limit? | List locally approved immutable snapshots |
| `ghost_list_sections` | project, offset?, limit? | List sections in the selected snapshot |
| `ghost_list_strings` | project, offset?, limit? | List strings in the selected snapshot |
| `ghost_list_structures` | project, structureId?, offset?, limit? | Page attached DWARF structure/class declarations or members of one declaration. |
| `ghost_list_symbols` | project, offset?, limit? | List symbols in the selected snapshot |
| `ghost_lua_correlate_source` | project, offset?, limit?, other, functionId? | Page candidate correlations based on compiler line tables and source structure |
| `ghost_lua_decompile` | project, offset?, limit?, functionId | Page proven or unresolved Lua bytecode reconstruction statements |
| `ghost_lua_disassemble` | project, offset?, limit?, functionId | Page decoded VM instructions in one Lua bytecode function |
| `ghost_lua_get_ast` | project, offset?, limit? | Page parent-linked Lua source syntax nodes |
| `ghost_lua_get_call_graph` | project, offset?, limit? | Page statically resolved or unresolved Lua call sites |
| `ghost_lua_get_cfg` | project, offset?, limit?, functionId | Page Lua control-flow nodes and their outgoing edges |
| `ghost_lua_get_constants` | project, offset?, limit?, functionId | Page Lua constants and their provenance |
| `ghost_lua_get_function` | project, functionId | Read a Lua function prototype |
| `ghost_lua_get_info` | project, offset?, limit? | Describe the static Lua snapshot and page diagnostics |
| `ghost_lua_get_simplified_source` | project, offset?, limit? | Page source lines after conservative static edits |
| `ghost_lua_get_transformation_log` | project, offset?, limit? | Page source edits with justification and input span |
| `ghost_lua_get_upvalues` | project, offset?, limit?, functionId | Page Lua upvalue descriptors |
| `ghost_lua_get_xrefs` | project, offset?, limit? | Page Lua binding or constant references |
| `ghost_lua_list_functions` | project, offset?, limit? | Page Lua function prototypes |
| `ghost_match_functions` | project, address, offset?, limit?, other | Find exact bytes, matching scalar projections, or same-symbol candidates in another approved project. |
| `ghost_open_project` | project | Validate access and obtain snapshot summary |
| `ghost_proof_compare_expressions` | width, inputs, assume?, left, right | Compare pure fixed-width arithmetic expressions using Z3 |
| `ghost_proof_compare_functions` | project, address, other, otherAddress, leftCarriers, rightCarriers, assume? | Compare straight-line modeled scalar return projections in two approved snapshots |
| `ghost_read_bytes` | project, address, length | Read up to 4 KiB from a file-backed section by VA |
| `ghost_rename_function` | project, address, text | Set a project-only name at an instruction address |
| `ghost_resolve_address` | project, address | Find containing section and inferred function |
| `ghost_search_functions` | project, query, offset?, limit? | Search original, demangled and locally renamed function names by substring. |
| `ghost_search_instructions` | project, address, end, query, offset?, limit? | Find mnemonic matches in a bounded address interval |
| `ghost_search_strings` | project, query, offset?, limit? | Find embedded ASCII literals by case-sensitive substring |
| `ghost_set_function_signature` | project, address, declaration | Store a user-authored display declaration for a function. |
| `ghost_sym_explore_decision_tree` | width, inputs, assume?, program, strategy?, queryBudget? | Explore explicitly authored scalar branch specifications using Z3 |
| `ghost_trace_dataflow_backward` | project, address, offset?, limit?, anchor, mode? | Page the modeled backward slice of an instruction or an SSA definition. Optional control edges describe possible influence. |
| `ghost_trace_dataflow_forward` | project, address, offset?, limit?, anchor, mode? | Page the modeled forward slice of an instruction or an SSA definition. Optional control edges describe possible influence. |
| `ghost_verify_project_integrity` | project | Hash the immutable local project bytes and compare the import digest |

A question mark marks an optional field. Default discovery advertises 80 read-only tools. The five original annotation tools require GHOST_WRITES=1. [Read-only discovery](dist/tool-schemas.json) · [Optional writes](dist/tool-schemas-with-writes.json)

### Research workflow

Use ghost_analyze_function_behavior to inspect observations, assumptions, inputs and observed effects for an approved function. Pull the graph with ghost_get_dependency_graph or use directional traces with a selected SSA definition or instruction. Mode all includes possible control edges. Memory results cover observed address references, promoted slots and explicitly unresolved effects.

GhostProof can compare authored expressions or compatible straight-line scalar return projections from two approved projects. Carrier ordering and declared assumptions are part of the comparison. GhostSYM feasibility scope is an explicitly authored branch tree. Evidence and investigation reads require an independent sharing decision for each record. Atlas needs local indexing and excludes snapshots with withdrawn grants or stale index revisions. [Proof scope](EXECUTION.md) · [Evidence workflow](EVIDENCE.md)

### Lua analysis

Start with ghost_lua_get_info. Source projects have AST, lexical references, source CFG and transformation logs. Bytecode projects have prototypes, instructions, constant pools, captures, CFG and partial reconstruction. The bytecode prototype IDs are local to a snapshot. Use functionId for operations on one prototype. A Lua source parser profile is a grammar selection. The exact bytecode dialect comes from the chunk header.

Use ghost_lua_correlate_source with project set to the source ID and other set to the bytecode ID. Both require approval. The response supplies candidate debug-line matches and diagnostics for missing or ambiguous lines. Paths stored in the debug chunk are never opened.

Use ghost_get_native_metadata for bounded section or load-command observations, ghost_verify_project_integrity for the retained-byte digest, and ghost_get_extension_info for local report descriptor capabilities. GhostEMU and GhostSYM ship as local tools. For their current scope, see the limitations.

### Interpreting whole-function results

- Start with `ghost_get_analysis_confidence` and `ghost_get_decompilation_diagnostics`. A modeled function has a low-word scalar model on the observed direct edges. A partial function can still provide IR, reachability, observed loops and diagnostics. A budget result identifies the function-sized limit. A legacy snapshot needs a local reimport to acquire new evidence.
- For a join, find a phi in `ghost_get_ssa`. Pair each operand with the predecessor at the same index. Follow its definition ID through `ghost_get_dataflow` with view `def_use`. A constant at a join requires agreement across incoming definitions. Use `ghost_get_loop_analysis` with view `components` for strongly connected components and `loops` for dominance backedges.
- For source mapping, attach a matching dSYM locally, then pass a code address to `ghost_get_source_mapping`. Use `ghost_get_debug_info` with view `locals` or `functions` for declarations. A source basename and line identify the mapping. Call `ghost_list_structures` with the returned structureId to retrieve member offsets.
- `ghost_get_indirect_branches` returns observed register or memory transfers with unresolved destinations. No jump-table reconstruction tool is advertised.
- `ghost_match_functions` ranks equal bytes, matching modeled scalar operations and shared names. Retain ambiguous matches. Use `ghost_get_function_diff` with `view` set to `assembly` or `pseudocode` for a bounded comparison at explicit function starts on each side.
- `ghost_assign_type` accepts int32_t or uint32_t for an existing modeled variable. `ghost_set_function_signature` stores a user declaration. `ghost_decompile` returns user declarations separately from emitted statements. Local undo and redo are available from the Project menu or project manager.

## Resources

| URI | Contents |
|---|---|
| ghost://projects | First page of approved snapshots |
| ghost://guide | Navigation and trust guidance |
| ghost://project/{id}/metadata | Parsed binary header |
| ghost://project/{id}/functions | First function inventory page |
| ghost://project/{id}/report | Deterministic summary |

Use the corresponding list tool for subsequent pages. Project resources recheck the local grant when read.

## Workflows

1. **Understand an unfamiliar program.** List approved projects, open a snapshot, read its binary info and summary, then list functions and strings. Use the ABI hint and provenance fields to qualify conclusions.
2. **Inspect a function.** List functions, copy a start address into get_function, and pass the returned address and end to disassemble. Read an individual instruction to inspect bytes and register accesses.
3. **Reconstruct control flow.** Page get_cfg for a function. Join each edge to nodes by address. Follow a branch with get_instruction and get_xrefs. Use the recursive traversal option in disassemble to inspect reachable instruction streams.
4. **Identify dependencies.** Inspect get_binary_info and list_imports. Separate linked libraries from symbols and use list_exports to see visible definitions.
5. **Compare authorized versions.** Approve both executables locally. Pass their IDs as project and other to compare_binaries. Compare named functions and their digest changes. Inspect each changed function in its own address space.
6. **Examine compiler output.** Compile fixtures/branches.c at the desired optimization levels, import each output, and compare _tally in the two projects. Keep file offsets and virtual addresses separate.
7. **Explain registers and stack use.** Request get_function for stack-pointer write sites. Use get_instruction at each site for source operands, register reads and writes. Interpret them under the ABI hint in get_binary_info.
8. **Correlate pseudocode.** Call decompile for _answer. Read the original instructions at the addresses attached to the lifted statements. Retain opaque operations and unresolved predicates when explaining more complex functions.

In these workflow descriptions, tool names without a prefix refer to the corresponding ghost_ tool.
