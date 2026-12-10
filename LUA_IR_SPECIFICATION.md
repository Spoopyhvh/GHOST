# GhostLua IR • Eclipse revision 1

The schema-2 Lua envelope carries engine revision `eclipse.3`. Chunk reports identify a dialect and root prototype. A prototype owns its frame, immutable constant pool, upvalue descriptors, child IDs and decoded words. Program counters and register indices are zero-based and scoped to that prototype. File offsets address the original chunk. Debug lines are optional. Use prototype ID plus PC to resolve evidence, including in stripped chunks.

An instruction can have decoded fields without an IR operation. For modeled words, ordered inputs and outputs distinguish registers, bounded ranges, constants, immediates, upvalues and the environment. Open ranges identify their producer. Conditional instructions carry a predicate and successors. Auxiliary data and fallback words remain addressable. An ordinary Lua expression can dispatch a metamethod, mutate state or raise an error. The effect inspector records possible dispatch separately from a known call site and retains unresolved operations.

Source emission tracks the current definition of each register. Instructions read the old definitions before parallel assignments introduce new synthetic names. A supported conditional or numeric loop explicitly carries values across its join. Missing definitions, uncertain cell lifetime and unsupported continuations decline emission. This is region-local definition tracking. The engine does not construct general interprocedural SSA.

Emitted lines carry text and, where backed by instructions, a PC, original byte offset, contributing PCs and reaching definitions. Closure lines link to a child prototype with its own map. Wrapper syntax such as the function signature is synthetic. Declines carry the reason and available site. The register listing, instruction stream and CFG remain inspectable for these prototypes. The source renderer limits frame size, instructions, nesting and output text.

Source AST relationships identify the source node, enclosing function and byte range. Initializer types describe an observation at that site. Return lists distinguish fixed arity from a final expression that may expand. Table fields and literal loader arguments are evidence of possible relationships. Runtime identity, loader resolution and purity may remain unknown.

## Virtualized source

GhostLua recognizes the LuaObfuscator dispatcher used by the resolver fixture through a digest of its non-comment tokens, excluding the packed string. It decodes other payloads with that dispatcher. Changes to the dispatcher require a separate opcode profile. String folding matches the audited XOR loop and bootstrap by their normalized operations, constants and captured bindings. Encrypted labels may vary. Conflicting bindings or writes to those captured cells disable the fold. The model assumes the standard Lua library functions.

Recovered prototypes follow the source functions in the existing function directory. Their VM PCs start at one. Instruction offsets are zero-based, half-open intervals in the unpacked payload. The operand mask selects one-based constant-pool indices. Closure instructions include capture descriptors. Readable statements carry the owning block and an inclusive PC range. Named VM intrinsics summarize tuple calls, loop control and upvalue operations. CFG reachability describes paths from a prototype entry.

On an approved project, call `ghost_trace` with `scope="variable"` and `target="m_flGoalFeetYaw"` to find field writes and their source evidence. Each registration includes a shortest known static call path from its callback to the writer. An empty registration list identifies a writer without an established callback path. The trace reports when its depth or node bounds cut off traversal. Use the returned function ID with `ghost_analyze`. The `luasource`, `luaop` and `luacfg` evidence references expose statements, records and blocks. Overview reports structural verification and runtime-equivalence status separately.

The regression fixture comes from [CSGO-HVH-LUAS](https://github.com/s0daa/CSGO-HVH-LUAS/blob/main/Primordial/resolver/resolver_v2.lua). Tests analyze it statically.
