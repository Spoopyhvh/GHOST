# GhostMCP tool reference

The audit preserved the 8.0 schemas and checked all 93 tools with opt-in writes enabled. See the [per-tool verification](MCP_VERIFICATION_REPORT.md).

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
| `ghost_atlas_search_literals` | project?, kind, prefix, offset?, limit? | Search indexed decoded strings or modeled constants in currently approved native snapshots |
| `ghost_compare_binaries` | project, other, offset?, limit? | Compare header summaries and function names in two approved snapshots |
| `ghost_create_bookmark` | project, address, text | Set a project-only bookmark at an instruction address |
| `ghost_decompile` | project, address, offset?, limit?, bestEffort? | Read experimental C-like statements with source addresses and IR operations. [Best-effort output](#best-effort-output) |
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
| `ghost_get_engine_capabilities` | None | Inspect supported formats and separate decoding, lifting and execution coverage |
| `ghost_get_evidence` | project, evidenceId | Read a shared observation and its separately attributed current annotation. |
| `ghost_get_evidence_history` | project, evidenceId, offset?, limit? | Page the local revision history of a currently shared evidence record. |
| `ghost_get_extension_info` | None | Describe the local declarative report extension API |
| `ghost_get_function` | project, address | Inspect a function and its annotations |
| `ghost_get_function_diff` | project, address, offset?, limit?, other, otherAddress, view? | Compare instruction bytes or pseudocode by block and sequence alignment within two explicitly selected functions. |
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
| `ghost_knowledge_get_relationships` | project, node, relation?, direction?, offset?, limit? | Read indexed relationships with static evidence addresses |
| `ghost_knowledge_query` | project, kind?, address?, prefix?, offset?, limit? | Page observed nodes in an approved native project knowledge index |
| `ghost_knowledge_trace_dependencies` | project, node, relation?, direction?, depth?, maxNodes?, offset?, limit? | Traverse bounded observed relationships within one approved snapshot |
| `ghost_language_get_info` | project, offset?, limit? | Inspect JavaScript, Python, JVM or WebAssembly reader metadata and diagnostics |
| `ghost_language_get_records` | project, offset?, limit?, view, functionId?, classId? | Page supported static language evidence with source or module offsets |
| `ghost_language_list_functions` | project, offset?, limit?, query? | Page static language functions and code object declarations |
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
| `ghost_proof_compare_functions` | project, address, other, otherAddress, leftCarriers, rightCarriers, assume? | Compare straight-line scalar returns, including promoted stack slots, in two approved snapshots |
| `ghost_proof_compare_memory_effects` | spec | Compare pure finite-array transformations and replay any counterexample |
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
| `ghost_vm_get_memory_map` | project, pageSize?, offset?, limit? | Page static planned image regions with W^X and range diagnostics |
| `ghost_vm_translate_image_address` | project, pageSize?, address, length? | Resolve a bounded image virtual range to its captured file backing or zero fill |

## Resources

| URI | Contents |
|---|---|
| ghost://projects | First page of approved snapshots |
| ghost://guide | Navigation and trust guidance |
| ghost://project/{id}/metadata | Parsed binary header |
| ghost://project/{id}/functions | First function inventory page |
| ghost://project/{id}/report | Deterministic summary |

Use the corresponding list tool for subsequent pages. Project resources recheck the local grant when read.

## Best-effort output

`ghost_decompile` with `bestEffort: true` adds a `bestEffort` object. The rest of the answer, including `status`, is the same as without it. The body is built from the saved bytes for this request and is not stored. `offset` and `limit` page both lists.

| Field | Meaning |
|---|---|
| status | `available`, or `unavailable` with a `reason`: fully modeled, too large, no valid code, another architecture, a project from an older engine, or an engine error |
| lines | `address`, `ir`, `text` and `confidence` (`modeled`, `inferred` or `unverified`) for each line. An unverified line has `why` |
| counts | Lines of the whole body by label. Declarations are counted apart |
| total, next | Length of the body and the next offset |
| omitted | What this page leaves out: `lines`, and the same counts. Null if nothing is left out |
| end, beyondReportBudget | Present if the saved report cuts this function off. `end` is its real end |
| warning, limitations | What the labels mean and what is not described |

[What the labels mean](LLIR_SPECIFICATION.md#best-effort-bodies)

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

## 7.0 analysis workflows

- Use ghost_get_engine_capabilities to select modeled architecture and format coverage. After approval and local knowledge indexing, query graph nodes, page incident relationships and trace bounded observed dependencies. The edge's evidence address leads back to ghost_get_instruction. Atlas literal search spans approved indexed snapshots.
- Page ghost_vm_get_memory_map and use ghost_vm_translate_image_address to locate file backing or zero fill. Both are static and reflect the captured project's bytes and current approval.
- Pass the finite-array specification in fixtures/proof/memory-disjoint.json as the spec object to ghost_proof_compare_memory_effects. Inspect assumptions, classification, solver budgets and replayed counterexamples. [Model and schema](SYMBOLIC_MEMORY.md)
- Approve .pyc and .class using their explicit modes. The language tools return provenance, function and instruction information, and paginated flow edges. Each instruction retains a file offset. Use the `pseudocode` view with a JVM or JAR method ID for integer statements and supported `if`/`else` branches. The response reports `structured` when it recovers conditional control flow. JAR results identify the class member that owns the bytecode.

Existing proof results can include verified aligned leaf-frame accesses, exact widths, and load/store addresses. ghost_get_memory_dependencies identifies reaching definitions for those accesses. Ghost returns an unsupported result for unmodeled memory such as partially overlapping stack slots. Runtime fixture and debugger tools remain local. Tool count and annotations are unchanged.
