# GhostLua static source analysis

GhostLua inspects source bytes and compiler-emitted chunks without starting a Lua runtime. The source layer uses a pinned MIT-licensed luaparse parser and Ghost's own scope analysis, statement CFG, simplification and candidate source correlation.

| Profile | Coverage |
| --- | --- |
| Lua 5.1, 5.2 and 5.3 | Parser dialect profiles, lexical bindings and captured locals |
| Lua 5.4 | Shared 5.3 grammar plus recognition and metadata for local variable attributes |
| LuaJIT | LuaJIT parser profile including extended identifiers |
| Luau | Dedicated grammar and bytecode decoding are unavailable |

The source parser accepts up to 512 KiB and 16,384 tokens and AST nodes. Delimiter nesting, AST depth and long bracket delimiter lengths have separate limits. Source spans are half-open byte offsets. Line and column values are one-based. The display uses UTF-8, and string constants include raw byte previews. Compiled chunks use their version-specific loaders and resource limits.

## Report API

- **analyzeSource(bytes, options)** accepts a Node Buffer. Set options.version to 5.1, 5.2, 5.3, 5.4, LuaJIT, or auto. Auto selects a parser profile and leaves the source's actual version unspecified.
- **info** records parser status, selected profile, byte length and SHA-256. **tokens** includes comment tokens. **ast** contains paginable nodes linked by parent IDs.
- **functions** contains the chunk and function declarations or expressions, including ordered parameters, varargs, parent IDs and upvalue descriptions. **bindings**, **constants** and **xrefs** link observations to source positions. The call graph marks globals, dynamic calls and reassigned function bindings as unresolved. Lexical matches are candidates.
- **cfg** describes normal statement-level flow. Constant conditions carry edge feasibility. An unresolved goto makes reachability unavailable for that function.
- **simplifiedSource** is a separate view. **transformations** records an operation, byte span, replacement and justification for each edit. The source bytes stay available independently.
- **dispatchCandidates** marks loops containing four or more equality alternatives for one syntactic selector. This is a complexity heuristic, with no claim about runtime flattening or intent.
- **correlateLuaSource(sourceReport, bytecodeReport, options)** pages debug line candidates across two caller-selected reports. Use sourceName to check the optional recorded basename and functionId to filter by bytecode prototype. Matching uses unique parent, source line range, parameter count and vararg evidence. Stripped chunks have no correlation data. A line may map to multiple expressions. The tool can establish line alignment and cannot establish that a specific source file produced a chunk.

## Simplification model

Folds cover small exact integer operations, primitive comparisons, literal string byte lengths and concatenation, boolean short-circuit expressions and field selection on a fresh table with unique constant keys and pure values. It can replace an unreachable while or if body when no goto or label can enter it, and can remove a same-binding assignment to an ordinary local. Edits preserve source line counts and pass a second syntax check. Unknown operand types, unresolved runtime calls, numeric edge cases and possible effectful expressions stay in the source view. Allocation timing, debug hooks, finalization, general data-flow and runtime metatables remain outside the model. Lua 5.4 local attributes are recorded, with cleanup flow and const-assignment validation still open.

## Verification

PUC Lua 5.1 pools numeric constants by equality, so a positive zero in an unreachable statement can affect the sign of a zero used later in the same function. Before returning edits in automatic and 5.1 modes, Ghost checks the input and rewritten syntax trees for compile-time negative zero. It withholds the whole edit set on risk, including constant powers and remainders whose platform folding is outside the model. The diagnostic and original source remain available.

Run the source and debug correlation suites from the repository.

~~~sh
node tests/lua_source.mjs
node tests/lua_correlate.mjs
~~~

With the six reference source trees built as described in `docs/LUA_BYTECODE.md`, run `GHOST_LUA_COMPILERS=/path/to/trees node tests/audit_lua_values.mjs` from the repository root. This differential suite checks observable metamethod calls, short-circuit effects, discarded returns, numerical subtypes and the 5.1 signed-zero constant pool. The runtimes execute only the suite's own fixtures and their Ghost rewrites.

The source suite checks scopes, upvalues, AST provenance, call candidates, statement CFG, simplification, budgets and 120 seeded mutations. Compiler differential runs accept optional dialect=interpreter-path arguments. Those runs evaluate only the self-authored fixture and generated primitive arithmetic plus string literals. The current corpus uses Lua 5.1.5, 5.2.4, 5.3.6, 5.4.8 and LuaJIT 2.1. Correlation covers all six checked-in debug builds including LuaJIT 2.0 and 2.1, plus stripped variants and ambiguous declarations.

## Closure and tuple reconstruction

A closure instruction lists its child upvalue indices, parent register or upvalue slots and byte offsets for the capture descriptors. When debug records identify an active local, Ghost includes its lifetime. The same register can be reused across lexical lifetimes. For Lua 5.1, capture words belong to the creating instruction. A summary on the child prototype omits a single binding when valid sites disagree.

Open call, tail-call and return instructions consume an explicit tuple only when its producer is the sole immediate predecessor and its start slot agrees with the instruction's frame. Open varargs and open call results preserve nil positions and zero-length tuples. LuaJIT uses the frame layout in the dump header to locate arguments. Close-sensitive transfers, open table writes and tuples across ambiguous control flow remain visible as unresolved.

Run `node tests/lua-reconstruction.mjs` against the checked-in fixtures. Set `GHOST_LUA_COMPILERS` to the six source trees listed in `docs/LUA_BYTECODE.md` to run the separate reference runtime assertions. These tests exercise only `capture-cells.lua` and `open-tuples.lua`, both authored for this repository. The production reader treats all chunks as data.
