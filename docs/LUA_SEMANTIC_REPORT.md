# GhostLua reconstruction verification

Six reference compilers produced debug and stripped chunks from the same self-authored source. All 12 listings matched the compiler's opcode sequences in each prototype. The six debug builds contain 400 instruction words, including seven auxiliary words. Ghost now models 381 of those words, up from 335 in the preserved 8.1 checkout. The remaining 12 words implement numeric-for initialization and stepping. Ghost identifies their paired control flow and register roles while continuing to label their VM arithmetic unresolved.

| Compiler | Words | Modeled words in 8.1 | Modeled words now | Auxiliary | Remaining unresolved | Fully modeled prototype listings in 8.1 → now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| PUC Lua 5.1.5 | 71 | 60 | 63 | 6 | 2 | 10 → 11 |
| PUC Lua 5.2.4 | 68 | 63 | 66 | 0 | 2 | 10 → 11 |
| PUC Lua 5.3.6 | 68 | 63 | 66 | 0 | 2 | 10 → 11 |
| PUC Lua 5.4.8 | 73 | 59 | 70 | 1 | 2 | 8 → 11 |
| LuaJIT 2.0 | 60 | 45 | 58 | 0 | 2 | 6 → 11 |
| LuaJIT 2.1 | 60 | 45 | 58 | 0 | 2 | 6 → 11 |

Each build contains 12 prototypes. The counts cover this fixture only. A fully modeled register listing can use runtime values and operations. Each measurement in the JSON log also gives the count for every decoded opcode. Stripped builds are excluded from the table to avoid counting identical instruction streams twice.

## Observable behavior

The test ran nine observable result groups per chunk against hand-written expectations. These cover register reuse between closed-over locals, writes through a detached cell, repeated invocation, a nested inherited upvalue, variadic return values with nil holes, zero-length tuples, and positive, negative, empty and singleton numeric loops. The 108 runtime results and 108 evaluations of the Ghost IR matched. Both debug and stripped cases exercised reconstruction. Original sources retained their SHA-256 hashes.

The IR evaluator is a test fixture with a 200-step budget. For the four small integer loop cases it uses the paired VM control points and register roles with an independent mathematical counter. This validates the range and captured-iteration behavior on those inputs. Zero step, conversion errors, overflow, floating-point rounding and VM-specific loop counter representations remain outside the numeric-loop reconstruction.

## Production changes

- PUC 5.1 CLOSE, the closing form of PUC 5.2/5.3 JMP, and LuaJIT UCLO describe the first register whose open upvalue cells detach from the frame. PUC frame exits report closure cleanup where applicable. The listing retains jump targets and original byte offsets.
- PUC 5.4 CLOSE and flagged returns can model ordinary captured cells. If the prototype has a TBC or generic-for preparation instruction, its close operations and flagged returns stay unresolved. An independently compiled 5.4 fixture invoked a real close metamethod, changed a table, and verified this conservative boundary.
- LuaJIT retains an open result tuple across a contiguous UCLO with a unique incoming edge and one successor at the next PC. An alternate incoming edge leaves the consumer unresolved. Its KNIL, TNEW and TSETV instructions now have register/table effects.
- Prototype names retain their original display strings and identify their synthetic origin. Positional parameters distinguish entry debug locals from synthetic register labels. Upvalue descriptors distinguish compiler debug names from synthetic slot labels. The raw debug records remain accessible. Numeric-loop evidence is attached to both the instruction and its CFG node, which page through the existing disassembly and CFG interfaces.
- A Lua 5.4 fixed return with an incompatible variadic-frame field previously acquired a modeled return. It now remains unresolved. A malformed required EXTRAARG previously allowed its owning instruction to retain modeled IR. The owner now reports a diagnostic and unresolved semantics. The test changes only owned chunk copies and never executes those modified bytes.

## Regression and interface checks

The earlier decoder tests passed 4,666 truncated prefixes, 600 seeded mutations and 12 reference listing comparisons. The earlier reconstruction suite kept its 72 targeted checks and one unsupported Luau case. Reported partial prototype cases fell from 12 to six as the six capture-cell functions gained complete register listings. The six open table-write cases remain partial. The signed-zero suite had zero mismatches in 96 cross-runtime comparisons, and 108 value and side-effect checks passed. All 18 dialect-sensitive string escape comparisons passed.

The SDK client read function signatures, numeric-loop CFG evidence, paged disassembly and closure cleanup listing text over the production stdio server. The same fixture was denied before its project grant and after live revocation. Saved projects retain their existing schema. Newly generated reports include the additional evidence fields.

## Reproduction

Build the reference trees documented in `LUA_BYTECODE.md`. Set `GHOST_LUA_COMPILERS` to the directory containing the six trees. To reproduce the before/after counts, point `GHOST_BASELINE_ROOT` at a checkout of `ghost-8.1-operation-integrity` with its normal dependencies available. Omit that variable for the candidate-only checks.

~~~sh
node tests/lua-lexical-exits.mjs
node tests/lua-lexical-mcp.mjs
node tests/lua-reconstruction.mjs
node tests/lua-bytecode.mjs
node tests/audit_lua_values.mjs
node tests/audit_lua.mjs
~~~

The first test compiles the two checked-in sources in a private temporary directory. Only its own compiler-produced chunks go to a Lua runtime. Ghost itself remains a static analyzer. The MCP test uses a disposable, separately approved project. Set `GHOST_TEST_RESOURCES` to the packaged Resources directory to test a relocated distribution. The local run used the development launchers under `dist`.

[Fixture and per-opcode results](../dist/v90/lua/lexical-exits.json) · [MCP results](../dist/v90/lua/lexical-mcp.json) · [Decoder regressions](../dist/v90/lua/previous-bytecode.log) · [Reconstruction regressions](../dist/v90/lua/previous-reconstruction.json)
