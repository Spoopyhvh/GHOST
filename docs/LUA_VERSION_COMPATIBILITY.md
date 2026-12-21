# Lua version compatibility

| Input | Verified path | Principal qualification |
|---|---|---|
| PUC 5.1.5 and 5.2.4 | Live compiler listings, stripped/debug chunks, reference behavior | Global and upvalue access follow the producing VM. |
| PUC 5.3.6 and 5.4.8 | Same checks, including fixed and open returns | Integer and float literals retain their category. Unsupported constants decline emission. Dynamic close effects restrict reconstruction. |
| LuaJIT 2.0 and 2.1 | Independent pinned compilers, debug/stripped dumps and reference execution | JIT comparisons still decline in part of the generated evaluation. |
| Luau | Explicit selection and native file routing | Compatible source can yield partial syntax evidence. No Luau-specific rewriting or bytecode reconstruction. |

Chunks select a reader by signature and encoded version. Source syntax can fit several dialects. A successful parse alone cannot identify the author's runtime. Select a dialect when interpretations differ. The supported observation model assumes an ordinary same-version runtime, normal chunk loading and no debug introspection of generated names, stack frames or instruction counts.

Reference revision hashes and build commands are in [the interpreter manifest](../verification/titan/optional-runtimes.md). Sources consulted include the [PUC Lua implementation](https://www.lua.org/source/5.4/), [LuaJIT bytecode definitions](https://github.com/LuaJIT/LuaJIT/blob/v2.1/src/lj_bc.h) and [Luau bytecode definitions](https://github.com/luau-lang/luau/blob/master/Common/include/Luau/Bytecode.h).
