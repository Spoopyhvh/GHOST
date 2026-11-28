# Efficient GHOST workflows

Each recipe is the smallest sequence that answers the question. Omit `project` lookups when the user gave a project ID.

## Explain one native function
1. `ghost_analyze {project, targets:["0x10"]}`. One call returns the signature projection, CFG metrics, calls and callers, constants, unsupported regions, pseudocode (when modeled), an assembly excerpt, annotations and shared evidence.
2. Only if needed: `ghost_evidence {project, refs:["ins:0x10-0x3c"]}` for the remaining instructions, or `["pseudo:0x10"]`, `["ssa:0x10"]`.

## Explain an authorized Lua function
`ghost_analyze {project, targets:["clamp"]}` (a name or `f2`). Source span, parameters, upvalues, calls (with confidence), constants and globals come back together. Use `src:L3-L9` or `luacfg:f2` refs for more.

## Several related functions
One call: `ghost_analyze {project, targets:["parse","validate","0x4010"], detail:"standard"}`. Up to 8 targets share one budget.

## Unknown executable
`ghost_overview {project}`, then `ghost_analyze` on the significant functions it lists (`functions` rows are `[address,name,bytes,directCallers,status]`).

## Find something
`ghost_search {query:"crc", kinds:["function","constant"]}`. Without `project` it searches every approved project. `semantic:["loop","leaf"]` filters by engine tags.

## Dependencies
- Who calls / what is called: `ghost_trace {project, target, scope:"calls", direction:"backward"|"forward", depth:3}`.
- Value flow: `ghost_trace {project, target, scope:"data", variable:"w0", direction:"backward"}`. Modeled functions use SSA. Partial functions fall back to a labeled heuristic over decoded register reads/writes.
- Stack slots: `scope:"memory"`.

## Compare
- Two binaries: `ghost_compare {project, other}`. Changed, added and removed functions, by symbol.
- Two functions: `ghost_compare {project, address, other?, otherAddress}`. Material differences without a proof.
- A proof is needed: add `formal:true`. Z3 runs over the full return register after GHOST re-lifts the original bytes. `proven-different` includes a counterexample. `unsupported` means one side is only partially modeled; that is not equivalence.

## Many independent questions
```
ghost_batch {project, ops:[
  {tool:"analyze", args:{targets:["init"]}},
  {tool:"search",  args:{query:"password"}},
  {tool:"trace",   args:{target:"init", scope:"calls"}}]}
```
Identical operations are answered once. Results come back in `ops` in order.

## Resume after compaction or in a new session
1. `ghost_resume {project}` lists shared investigations.
2. `ghost_resume {project, investigation}` returns objective, findings (analyst conclusions), open questions, evidence refs, assumptions, `remaining` and `stateDigest`.
3. Later: `ghost_resume {project, investigation, since: stateDigest}` returns `unchanged` or the new state.

## Re-checking earlier results
Pass the `digest` (whole result) or per-function `d` values in `known`. Unchanged results come back as short markers after GHOST re-checks authorization.
