# Independent Lua and guest execution checks

## Reference builds

The previously built interpreters were absent. The six historical interpreter versions were rebuilt in a private temporary directory from upstream sources. The four PUC Lua release archive hashes matched the upstream download table before extraction. The LuaJIT historical versions in LUA_BYTECODE.md encode the Git commit time. Each matched a distinct commit in the upstream repository and the independently built interpreter reported the expected version. [PUC Lua release checksums](https://www.lua.org/ftp/) · [LuaJIT 2.0 revision](https://github.com/LuaJIT/LuaJIT/commit/d7b8df8edd962bd5acb800c86be5ad88d407bd37) · [LuaJIT 2.1 revision](https://github.com/LuaJIT/LuaJIT/commit/3bfb8fa4ab970b36d42d108ead04e92341c49998)

| Reference interpreter | Architecture | Source archive SHA-256 or Git revision |
|---|---|---|
| PUC 5.1.5 | ARM64 | 2640fc56a795f29d28ef15e13c34a47e223960b0240e8cb0a82d9b0738695333 |
| PUC 5.2.4 | ARM64 | b9e2e4aad6789b3b63a056d442f7b39f0ecfca3ae0f1fc0ae4e9614401b69f4b |
| PUC 5.3.6 | ARM64 | fc5fd69bb8736323f026672b1b7235da613d7177e72558893a0bdcd320466d60 |
| PUC 5.4.8 | ARM64 | 4f18ddae154e793e46eeab727c59ef1c0c0c2b744e7b94219710d76f530629ae |
| LuaJIT 2.0.1795119574 | x86-64 (Rosetta) | d7b8df8edd962bd5acb800c86be5ad88d407bd37 |
| LuaJIT 2.1.1795687819 | ARM64 | 3bfb8fa4ab970b36d42d108ead04e92341c49998 |

The PUC builds used `make -j3 macosx`. Both LuaJIT builds used `MACOSX_DEPLOYMENT_TARGET=14.0 make -j3` with `CC='clang -arch x86_64'` for 2.0. The host toolchain was Apple clang 21.0.0. The resulting directory was supplied as GHOST_LUA_COMPILERS. The source test additionally received all six explicit dialect and executable path arguments listed in scripts/test.sh. The interpreters ran only repository-owned fixtures and generated reference programs.

## Lua production path checks

All eight commands below exited zero.

| Test under tests/ | Measured result |
|---|---|
| audit_lua_values.mjs | Six runtimes. All 108 value observations matched. All 96 reconstructed signed-zero executions agreed with 48 reference executions. Zero unguarded rewrites. |
| lua-bytecode.mjs | 18 compiler chunks, 4,666 truncated prefixes, 600 seeded mutations and 12 live compiler listing comparisons. |
| lua-reconstruction.mjs | 72 supported, six partial, one unsupported and zero observed incorrect cases. Twelve checks used live runtimes. |
| lua-lexical-exits.mjs | 12 compiler listings and 108 matching reference and IR observations. Exercised the dynamic cleanup guard. |
| lua_source.mjs | 120 seeded source mutations plus closure, arithmetic and long-string tests against the six supplied interpreters. |
| audit_lua.mjs | 18 runtime checks, zero failures. |
| lua-lexical-mcp.mjs and lua_correlate.mjs | Local MCP lexical reconstruction and source correlation assertions passed. |

## Seeded Lua simplification differential

All four original 150-program seeds completed across the six reference runtimes. The test compares printed program output and captures the first normalized line of interpreter errors. It classifies diagnostic-only differences separately when normalizing operand debug names makes outputs equal. Each comparison corresponds to an original and a rewritten execution. Only transformed program/dialect combinations enter this count.

| Seed | Runtime pairs compared | Diagnostic-only differences | Other mismatches |
|---|---:|---:|---:|
| 0x10a5eed | 854 | 10 | 0 |
| 0x10a5eee | 882 | 59 | 0 |
| 0x10a5eef | 901 | 18 | 0 |
| 0x10a5ef0 | 919 | 20 | 0 |
| Total | 3556 | 107 | 0 |

## Guest isolation and replay

The initial in-sandbox emulation_lab.py run exited with signal 4. The four controlled guest suites then ran with approved local JIT permissions using `.deps/bin/python -I` and Unicorn 2.1.4. Each exited zero. Sandbox settings and guest permissions were unchanged.

| Test under tests/ | Measured result |
|---|---|
| emulation_lab.py | 50 ARM64/x86-64 fixtures with independently assembled bytes, mapping protections, breakpoints, watchpoints and restored trace replay. |
| emulation_image.py | 64 comparisons using four pinned freestanding Mach-O builds. Guest bounded memory, full-state replay and an independent C/formula oracle were exercised. |
| audit_guest.py | All ten assertions passed across both ISAs. They cover call-frame alignment, legacy replay, snapshot ownership and terminal image-fault restoration and continuation. |
| guest_leaf_execution.py | 144 comparisons across 12 program builds, three CLI cases, identity denials and a separate native oracle. The inputs include arithmetic wraparound, negative zero and a subnormal. |

Detailed command output is retained in [runtime-logs](runtime-logs/). These finite tests cover the controlled fixtures and supported guest emulation paths.
