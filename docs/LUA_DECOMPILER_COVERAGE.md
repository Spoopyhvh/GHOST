# Executable Lua reconstruction

At the starting checkpoint, bytecode produced register listings. Eclipse emits a standalone function expression for supported prototypes. Values and parameters have synthetic names. Emission covers supported fixed/open returns, adjacent tuple producers and consumers, tail calls, indexed operations, arithmetic, immutable lexical captures, selected conditional regions and numeric loops. An unsupported region withholds executable source for the prototype and retains its partial listing.

The owned holdout has ten exported functions, one nested function and a root. All seven preregistered leaves were emitted and behavior-checked under six compilers, each with and without debug information. All ten exports and the root were recovered in every build. The nested closure ran correctly inside its factory. Its standalone prototype required the parent binding and was declined independently. This gives 11 of 12 independent function expressions in each build, or 132 of 144 variants. These variants represent twelve definitions.

The separate seeded laboratory generated 36 programs. All four stock runtimes matched for all 36. Both JIT runtimes matched on 26 and declined ten each. The oracle checked 784 observations across 196 accepted variants. No observed value mismatch occurred. The 20 declines concerned JIT comparison control flow. Tests use owned programs and expected outputs. Real-world coverage is recorded separately in [the corpus report](LUA_REAL_WORLD_BENCHMARKS.md).

Reproduce with the pinned trees in GHOST_LUA_COMPILERS and run `node tests/eclipse-source.mjs` and `node tests/eclipse-lab.mjs`. Detailed results are in [evaluation.json](../verification/eclipse/evaluation.json) and [lab.json](../verification/eclipse/lab.json).
