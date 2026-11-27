# GhostKnowledge

GhostKnowledge stores a deterministic relationship index for one native analysis snapshot and report revision. Rebuilding an index runs in one SQLite transaction. A failed rebuild leaves the previous index intact.

## Index and query

Approve a controlled fixture and then index it locally.

```sh
project=$(dist/ghost-project approve fixtures/branches-arm64)
dist/ghost-project knowledge-index "$project"
```

Use the returned project ID with the MCP tools.

| Tool                               | Inputs                                                                               | Output                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| ghost_knowledge_query              | Project, optional kind, virtual address and literal prefix, bounded offset and limit | Nodes with deterministic IDs, labels and optional virtual addresses                              |
| ghost_knowledge_get_relationships  | Project, node ID, optional relation, direction and pagination                        | Incident edges with native evidence addresses and the observation kind                           |
| ghost_knowledge_trace_dependencies | Project, node ID, relation, direction, depth, node limit and pagination              | Breadth-first visited nodes, a first-discovery edge for each node, and explicit traversal limits |
| ghost_atlas_search_literals        | String or constant kind, nonempty prefix, optional project filter and pagination     | Decoded strings or modeled SSA constants from the current approved indexes                       |

Start by querying functions with prefix \_main. Pass the returned ID to the relationship tool with outgoing direction and relation calls. The dependency traversal defaults to outgoing call relationships. To follow modeled value operands, select a value node and use the depends-on relation. Traversal can include a starting node at depth zero, up to 128 visited nodes, depth eight and 512 examined edges. The results identify whether the traversal was cut short. Larger pages are rejected.

Literal search uses SQLite indexes over normalized decoded strings or modeled constants. Matching is case-insensitive and literal, including percent and underscore characters. Constants are rendered in canonical hexadecimal without leading zeroes. A full global page provides a next offset that can resolve to an empty page if there are no more visible results. Offsets are bounded at 131,072. Use a narrower prefix or a selected project to refine large global searches. The global search omits a cross-project result count.

## Observation model

- A function or instruction is a snapshot observation. The contains relationship uses the snapshot's inferred function interval.
- The calls relationship comes from a direct call reference. The evidence address is the call site. A destination without a known node is stored as an unresolved location.
- The references relationship records the original reference kind. It can represent data or control evidence and does not imply runtime execution.
- The defines and depends-on relationships come from available modeled SSA. Phi nodes and input values are model constructs. The graph does not treat them as decoded writes.
- A library link records a listed loader dependency. It establishes neither runtime resolution nor an imported symbol's exact implementation.

The index is bounded to 8,192 functions, 32,768 instructions, 4,096 symbols, 4,096 strings, 1,024 libraries, 32,768 cross-references, 16,384 SSA values and 131,072 edges per snapshot. The response lists any limits that omitted rows. Recorded fixture evidence establishes these edge types. Types, cross-program semantic relationships, indirect calls, and attribution of investigation conclusions remain separate from this index.

A project must be approved to build and query this index. All worker reads check approval and report revision. The response path rechecks those checks, including each project contributing a global literal hit. Indexes become inaccessible on project revocation or after snapshot reanalysis. Rebuild after reanalysis. Revocation keeps the local index alongside the retained project data. Binary names, symbols and strings remain untrusted display data.

## Verification

```sh
node tests/knowledge.mjs
node tests/knowledge-benchmark.mjs
```

The direct suite checks native call edges against the underlying decoded references, resolves modeled SSA operands and constants, verifies paging, and exercises rollback and revocation races. The benchmark compares a simple cached-snapshot scan with indexed relationship paging on synthetic static reference lists. It measures in-memory lookup mechanics and excludes parsing, transport and disk latency.
