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
- **instructions** reports zero-based word indices and original byte offsets, numeric opcodes and raw words. Operands use registers, upvalues, constants, immediates, targets, prototypes or an open register range. Recognized register operations include a typed **ir** record. Auxiliary words stay in disassembly while control flow skips them.
- **cfg** uses block IDs within each function. Its directions record normal VM flow, including loops, skips and known fast-path versus metamethod edges. Exceptions and protected-call handlers remain outside the graph.
- **pseudocode** uses **R**, **U**, and **K** prefixes for registers, upvalues and constants. A range such as **R1..R2** denotes consecutive slots. Branch labels refer to zero-based instruction indices. Each line retains its encoded offset and optional compiler line. Unsupported effects remain visible as unresolved. A modeled listing represents the selected VM semantics as register pseudocode.
- **Closures** identify the child prototype and each captured parent register or inherited upvalue. Each capture includes its descriptor byte offset and, for Lua 5.1 inline words, its instruction index. Complete debug scopes provide the parent local's name and lifetime, which distinguish shadowed locals that reuse a slot. A Lua 5.1 prototype created with disagreeing captures retains separate bindings at each creation site.
- **Arity** reports fixed arguments and results, discarded results and nil padding. An open call or vararg producer can pass its complete tuple directly to a compatible call, tail call or return. The producer must be the sole immediate predecessor and its register base must match the consumer's frame. LuaJIT call arguments account for the extra frame slot in FR2 dumps. Joins, open table writes and close-sensitive transfers remain unresolved. Lua 5.4 also models entry frame adjustment and fixed-count SETLIST with extended indices. [Lua 5.3 opcodes](https://www.lua.org/source/5.3/lopcodes.h.html) · [Lua 5.4 opcodes](https://www.lua.org/source/5.4/lopcodes.h.html) · [LuaJIT ARM64 VM](https://github.com/LuaJIT/LuaJIT/blob/v2.1/src/vm_arm64.dasc)
- **callGraph** identifies calls when the callee register can be traced to a closure within the same block. Other calls retain their call site and an unresolved destination.
- **xrefs** records constant-pool, upvalue and prototype references with instruction offsets. LuaJIT separates the garbage-collected and numeric constant pools. Strings preserve original bytes as hexadecimal. Large integers, nonfinite floats and negative zero use string representations.

The reader limits each chunk to 2 MiB, 512 prototypes, and 32,768 aggregate serialized items. Stock nested prototypes are limited to 64 levels. The reader caps individual string payloads at 16 KiB and cumulative string payloads at 512 KiB. Analysis caps capture evidence at 16,384 rows and clips repeated debug names in capture rows at 96 characters. Malformed structure returns a byte-offset error. A chunk with unusable operands, unsupported instructions or unresolved effects can still retain disassembly and diagnostics. The info status refers to structural decoding. Prototype pseudocode has its own model status.

## Verification

The decoder corpus covers self-authored nested closures, upvalues, loops, branches, tables, higher-order calls, large integers, binary strings and operand order. The reconstruction corpus adds a mutable cell shared by sibling and nested closures, shadowed locals that reuse a stack slot, and fixed and open result sequences. The default suites read the saved compiler chunks offline. Optional runtime checks execute only the checked-in source fixtures authored for this project.

~~~sh
node tests/lua-bytecode.mjs
node tests/lua-reconstruction.mjs
GHOST_LUA_COMPILERS=/path/to/compiler-tree node tests/lua-bytecode.mjs
GHOST_LUA_COMPILERS=/path/to/compiler-tree node tests/lua-reconstruction.mjs
node tests/lua-bytecode-bench.mjs
~~~

The optional root contains lua-5.1.5, lua-5.2.4, lua-5.3.6, lua-5.4.8, LuaJIT-2.0 and LuaJIT-2.1 source trees with binaries under src. Build Lua with **make macosx**. LuaJIT 2.0 requires an x86-64 build on the tested Apple Silicon host. The fixture generator used **luac -o** or **luac -s -o** and **luajit -bg** or **luajit -bs**. Both LuaJIT builds also need their source-tree modules on LUA_PATH.

The original differential suite checked 18 compiled chunks, rejected 4,666 truncated prefixes, handled 600 single-bit mutations and matched 12 compiler opcode listings. The reconstruction suite checked 12 additional compiled chunks and 12 original-source executions against the six reference runtimes. It recorded 72 successful targeted reconstruction checks, 12 partial whole-prototype cases involving cleanup or open table writes, one unsupported Luau case and zero incorrect results in the tested cases. Malformed descriptors, conflicting Lua 5.1 creation sites and invalid tuple relationships have separate negative checks. The results measure this fixture corpus. [Reconstruction counts](../dist/v8/lua-reconstruction.json) · [Decoder tests](../dist/v8/lua-bytecode.txt)

An ARM64 Node 26.13.0 benchmark measured 3.438 ms median and 5.231 ms p95 across 100 batches of 34 chunks, with 1,258 instructions and 21,533 input bytes per batch. It excludes startup, file I/O, SQLite and MCP serialization. An earlier run used a smaller corpus. The same fixtures also passed a local MCP check through the existing disassembly and decompilation tools, including grant and live revocation. [Benchmark](../dist/v8/lua-bytecode-benchmark.json) · [MCP log](../dist/v8/lua-mcp.txt)

The arity fixture additionally checks four stock Lua versions against explicit argument and result counts and nil padding. The optional compiler run checks the original self-authored source results and uses Lua 5.4 to generate and verify a 301-element table constructor with extended SETLIST indices. [Lua 5.3 VM instructions](https://www.lua.org/source/5.3/lopcodes.h.html) · [Lua 5.4 VM instructions](https://www.lua.org/source/5.4/lopcodes.h.html)
