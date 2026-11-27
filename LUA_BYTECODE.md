# GhostLua bytecode

GhostLua parses the serialized format and decodes four-byte virtual-machine instructions in a bounded Node process. Lua and LuaJIT were used as reference compilers for the checked fixtures. The product parses imported chunks as data.

| Dialect | Verified producer | Notes |
|---|---|---|
| Lua 5.1 | 5.1.5 ARM64 | Closure capture descriptors appear as inline MOVE/GETUPVAL words |
| Lua 5.2 | 5.2.4 ARM64 | Function filenames and line tables appear in debug records |
| Lua 5.3 | 5.3.6 ARM64 | Integer and floating-point types remain distinct |
| Lua 5.4 | 5.4.8 ARM64 | Variable-width counts, compact line deltas, absolute line records, register arithmetic with recognized metamethod fallback pairs |
| LuaJIT 2.0 | 2.0.1795119574 x86-64 | Dump version 1, verified under Rosetta |
| LuaJIT 2.1 | 2.1.1795687819 ARM64 | Dump version 2, constant tables and supported dump flags |

Nonstandard Lua builds with unknown widths or numeric encodings return an error. Lua 5.1 and 5.2 trust the declared number representation because their headers omit numeric sentinels. Recognized LuaJIT dump versions still depend on the producer's opcode layout. Luau has its own bytecode format and loader, which are outside current coverage. [Lua chunk readers](https://www.lua.org/source/) · [LuaJIT dump definitions](https://github.com/LuaJIT/LuaJIT/blob/v2.1/src/lj_bcdump.h)

## Report contract

- **info** carries the chunk version, byte order, debug availability, status and root prototype ID. Root IDs follow serialized order, which places child LuaJIT prototypes first. Stripped chunks omit source line metadata.
- **functions** lists prototypes with source labels, line ranges, local scopes, parent and child IDs, frame and argument counts, upvalue descriptors, constants, decoded instructions, control flow and register pseudocode.
- **instructions** reports zero-based word indices and original byte offsets, numeric opcodes and raw words. Operands use register, upvalue, constant, immediate, target or prototype fields. Recognized register operations include a typed **ir** record. Auxiliary words stay in disassembly while control flow skips them.
- **cfg** uses block IDs within each function. Its directions record normal VM flow, including loops, skips and known fast-path versus metamethod edges. Exceptions and protected-call handlers remain outside the graph.
- **pseudocode** uses **R**, **U**, and **K** prefixes for registers, upvalues and constants. A range such as **R1..R2** denotes consecutive slots. Branch labels refer to zero-based instruction indices. Each line retains its encoded offset and optional compiler line. Unsupported effects remain visible as unresolved. A modeled listing represents the selected VM semantics as register pseudocode.
- **Fixed arity** stock Lua calls show explicit argument and result counts, including discarded results. Fixed vararg copies have consecutive outputs and nil padding. Open arity stays unresolved because it depends on the runtime stack top. Lua 5.4 adds explicit entry frame adjustment and raw array writes for fixed-count SETLIST, including an extended start index.
- **callGraph** identifies calls when the callee register can be traced to a closure within the same block. Other calls retain their call site and an unresolved destination.
- **xrefs** records constant-pool, upvalue and prototype references with instruction offsets. LuaJIT separates the garbage-collected and numeric constant pools. Strings preserve original bytes as hexadecimal. Large integers, nonfinite floats and negative zero use string representations.

The reader limits each chunk to 2 MiB, 512 prototypes, and 32,768 aggregate serialized items. Stock nested prototypes are limited to 64 levels. The reader caps individual string payloads at 16 KiB and cumulative string payloads at 512 KiB. Malformed structure returns a byte-offset error. A chunk with unusable operands, unsupported instructions or unresolved effects can still retain disassembly and diagnostics. The info status refers to structural decoding. Prototype pseudocode has its own model status.

## Verification

The checked fixtures use two self-authored examples. The first contains nested closures, upvalues, a loop, a branch, a table and higher-order calls. The second checks large integers, binary strings and operand order in numeric instructions. The default suite reads the saved compiler chunks offline. The optional differential run invokes the reference compiler's listing mode on these known fixtures.

~~~sh
node tests/lua-bytecode.mjs
GHOST_LUA_COMPILERS=/path/to/compiler-tree node tests/lua-bytecode.mjs
node tests/lua-bytecode-bench.mjs
~~~

The optional root contains lua-5.1.5, lua-5.2.4, lua-5.3.6, lua-5.4.8, LuaJIT-2.0 and LuaJIT-2.1 source trees with binaries under src. Build Lua with **make macosx**. LuaJIT 2.0 requires an x86-64 build on the tested Apple Silicon host. The fixture generator used **luac -o** or **luac -s -o** and **luajit -bg** or **luajit -bs**. Both LuaJIT builds also need their source-tree modules on LUA_PATH.

The measured differential run checked 18 compiled chunks, rejected all 4,666 truncated prefixes and passed 600 single-bit mutation tests and 12 compiler opcode-list comparisons. A local ARM64 Node 26.13.0 run measured 1.533 ms median and 2.076 ms p95 across 100 batches of 18 chunks (578 instructions, 8,565 input bytes per batch). The benchmark excludes startup, file I/O, SQLite and MCP serialization. This subsystem has no earlier release baseline.

The arity fixture additionally checks four stock Lua versions against explicit argument and result counts and nil padding. The optional compiler run checks the original self-authored source results and uses Lua 5.4 to generate and verify a 301-element table constructor with extended SETLIST indices. [Lua 5.3 VM instructions](https://www.lua.org/source/5.3/lopcodes.h.html) · [Lua 5.4 VM instructions](https://www.lua.org/source/5.4/lopcodes.h.html)
