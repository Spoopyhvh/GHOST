# Compound MCP tools (GHOST 9.2)

Eight tools coordinate existing engines locally: GhostCore reports, GhostIntelligence behavior and flow, GhostLua, the evidence store and GhostProof. No new analysis engine was added. Each request runs in one analysis worker against one parsed snapshot, reuses per-report indexes and the content-addressed cache, and returns a compact JSON text block. Source: `server/efficiency/compound.mjs`.

## Response format `ghost-compact/1`
- One `text` content block, with no `structuredContent` duplicate. Legacy tools keep `structuredContent` plus an identical text block for compatibility.
- `rev` names the analysis revision `r:<project prefix>:<report revision>:<engine revision>`.
- `digest` covers the whole result. Each function block carries `d`. A client that passes `known` digests receives `{"unchanged": true}` when its copy is current. Authorization is checked first, so a digest never acts as a credential.
- `detail`: `brief` (4,000-byte budget), `standard` (16,000) or `detailed` (64,000, with paging through `ghost_evidence`). `size` reports measured bytes, the budget, and `estTokens` (bytes ÷ 4, an estimate).
- Row arrays with a `key` or `keys` legend replace repeated object field names.
- Long shared texts (limitations, diagnostic reasons) are emitted once in `legend` and referenced by code (`L1`, `L2`, …).
- Budget enforcement only shortens optional lists (assembly, pseudocode, IR, rows, calls, constants, …). Every shortened list ends with `{"omitted": N, "ref": "…"}` and the result carries `truncated: true`. Status, limitations, warnings, diagnostic codes and access notes are never removed. Whole function analyses and batch results are never dropped. When essential content alone exceeds the budget, it is kept intact and a `warning` says so.

## Evidence categories
`engine` direct engine observations · `heur` heuristic findings · `notes` user annotations · `ev` shared evidence (GhostCore observation plus an unverified analyst note) · analyst conclusions in `ghost_resume` (`findings`, `open`, `rejected`) · `formal` Z3 results (only from `ghost_compare` with `formal: true`) · `unsup` unsupported or out-of-model regions · `limits` scope limits. `sig.projection` states what the reconstruction describes of the return value. "low 32 bits … reconstructed (upper bits not described)" is not a statement about the full return.

## Tools
| tool | does | replaces (typical legacy sequence) |
|---|---|---|
| `ghost_overview {project?}` | Without a project: approved projects. With one: format, architecture, ABI, counts, model coverage, code sections, libraries, imports/exports, significant functions (entry first, then by callers, names, size), string sample, limitations, shared record counts. Lua: functions, call totals, external names, constants. | `list_projects`, `open_project`, `get_binary_info`, paged `list_functions`, `list_imports`, `list_exports` |
| `ghost_analyze {project, targets[≤8]}` | Per function: range, status, size, signature projection, CFG metrics, direct calls and callers, unresolved indirect transfers, immediates, grouped unsupported diagnostics, behavior counts and effects, annotations, shared evidence, pseudocode (modeled) and an assembly excerpt, plus refs for the rest. Lua: span, parameters, upvalues, calls with confidence, callers, constants, globals, transformations, source lines. | `get_function`, `decompile`, `disassemble`, `get_cfg`, `get_xrefs`, `get_function_signature`, `get_decompilation_diagnostics`, `analyze_function_behavior`, `list_evidence` (per function) |
| `ghost_search {query, project?, kinds?, semantic?}` | Ranked (exact > prefix > substring, then kind) bounded hits over function names (original, demangled, renamed), symbols, strings, immediates, instruction mnemonics, annotations and shared evidence, across approved projects (≤32). Engine tags: `modeled partial legacy leaf loop returns64 indirect uncalled`. | `search_functions`, `search_strings`, `search_instructions`, `atlas_search`, `list_evidence` |
| `ghost_trace {project, target, scope, direction}` | `calls`: bounded BFS over direct calls (depth ≤8, nodes ≤128). `data`: SSA slices via GhostIntelligence for modeled functions. For partial functions it falls back to decoded register reads/writes in linear order, explicitly labeled heuristic. `memory`: promoted stack slots. For a scalar field store, set `direction: "backward"` and pass the instruction address as `anchor` to follow object and value arguments through direct callers. `jni`: select a JVM class and native library with `project` and `other`. Use the Java method ID or the native symbol/address in the starting project. Lua: calls and binding references. | `knowledge_query` + `knowledge_trace_dependencies`, `trace_dataflow_*`, `get_memory_dependencies` |
| `ghost_compare {project, other?, address?, otherAddress?, formal?}` | Binaries: changed/added/removed functions by symbol with aligned edit counts. Functions: byte identity, normalized digest, aligned instruction changes, immediates and callee changes, return width and model status, plus a row diff. `formal: true` runs the existing `proof_compare_functions` path, re-lifting the approved original bytes, over the full return register. Partial functions return `unsupported` without invoking the solver. | `compare_binaries` + `get_function_diff` ×N; `get_function_signature` ×2 + `proof_compare_functions` |
| `ghost_evidence {project, refs[≤16], rev?}` | Exact evidence by reference, paged (see below). A `rev` that no longer matches fails as a stale reference. | `disassemble`, `read_bytes`, `get_ir`, `get_ssa`, `get_cfg`, `decompile`, `get_xrefs`, `get_evidence`, `lua_*` |
| `ghost_resume {project, investigation?, since?, checkpoint?}` | Objective, confirmed findings, open and rejected hypotheses with evidence links, evidence refs with staleness, competing evidence, latest checkpoint, assumptions, remaining work and `stateDigest`. `since` returns `unchanged`. `checkpoint` lists hypotheses changed since that checkpoint. | `list_investigations`, `get_investigation_report`, `get_evidence` ×N |
| `ghost_batch {project?, ops[≤16]}` | Runs overview/analyze/search/trace/compare/evidence operations in one worker. Each operation is validated with the direct tool's schema; identical operations are answered once; intermediate analyses are shared; at most two formal comparisons; a 7-second internal deadline reports remaining operations as `pending`; no nesting. | any of the above |

### Evidence references
`fn:0x10` · `ins:0x10-0x3c` (address, bytes, mnemonic, operands, file offset) · `bytes:0x10-0x20` (approved original bytes, ≤4096) · `ir:0x10[-end]` · `ssa:0x10` · `cfg:0x10` · `blk:0x18` · `pseudo:0x10` · `diag:0x10` · `xref:0x10` · `lua:f2` · `luacfg:f2` · `luaconst:f2` · `luaop:f2` · `src:L3-L9` (≤400 lines) · `ev:<uuid>` (shared only) · `inv:<uuid>` (shared only) · `proof:0xA:0xB` (re-runs the formal comparison; never cached). The grammar is a fixed regular expression in `server/efficiency/common.mjs`. A reference is resolved only inside the project named by the request, and only after that project's approval is checked.

## Authorization
A compound result records every project, evidence record and investigation it touches. The primary thread re-checks each against current approval and sharing (`server/efficiency/access.mjs`), in the same synchronous span as the audit write. That audit write is linearized against revocation through the visibility revision, exactly as for legacy tools. Cache hits take this path unchanged. Batch-level projects are authorized before any operation runs, and per-operation projects are checked individually.

## Limits
| limit | value |
|---|---|
| targets per analyze | 8 |
| references per evidence call | 16 |
| batch operations | 16, no nesting, ≤2 formal comparisons, 7 s deadline |
| search projects / page | 32 / 256 |
| trace depth / nodes | 8 / 128 |
| request size | 64 KiB (stdio closes the session on overflow, by design) |
| response size | 1.5 MB hard limit (unchanged) |
| worker timeout | 10 s (compare and evidence 15 s, batch 20 s) |


For partial native functions, `ghost_analyze` exposes the first reachable blocker in address order when the saved snapshot contains that evidence. The result includes its instruction, a block-local estimate of dependencies on the integer return register and caller-visible memory, and a replay command. Unknown effects remain explicit at control-flow and modeling boundaries. Running the command locally reanalyzes the approved captured bytes using their original architecture, slice and instruction budget and compares the new blocker with the stored observation. For recovered integer leaves, `recoveredProjection` gives the width or memory effect and `pseudo:<address>` retrieves the complete C view. The scalar proof status remains independent.
