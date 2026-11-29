# Eclipse baseline

The starting point is 9d2dab2, the installed GUTS Edition checkpoint. GhostLua has separate source, PUC chunk and LuaJIT dump readers. Its bytecode renderer emits register listings, including VM helper notation. No baseline bytecode path returns a standalone reconstructed Lua function expression.

The six pinned reference compilers were rebuilt locally. The decoder rerun compared 12 compiler listings and exercised 4,666 truncated prefixes and 600 mutations. The lexical-exit fixture has twelve source prototypes compiled six ways. Across its debug variants 66 of 72 listings are entirely modeled. Numeric loop preparation and stepping account for the six partial listings. Complete register modeling alone does not establish lexical scope, executable source or observable equivalence. See verification/eclipse/base-* for independent results.

Four independently rerun seed campaigns reproduced 3,556 original/rewrite pairs with 107 diagnostic-wording changes and zero other measured differences. The historical value and signed-zero checks passed. This establishes finite behavioral evidence for the starting simplifier. It provides no baseline for standalone source equivalence.
