# Static transformations and observations

Eclipse extends the existing bounded source simplifier with adjacent lexical string propagation. For example, a local initialized from a string literal and used in a subsequent literal concatenation can supply its known bytes. The rule checks binding identity and rejects intervening writes or calls. It emits escaped Lua bytes, tracks the original span and definition, and records the rewrite justification. Unknown inputs and Luau syntax-only results retain their uncertainty.

The four historical seeds compared 3,556 original/rewrite runtime pairs across six reference interpreters. There were 107 differences confined to normalized diagnostic wording and zero observed mismatches in the other measured outputs. The signed-zero regressions also passed. The new regression executes the original and simplified embedded-NUL expression on all six runtimes and checks byte length and contents. Barrier cases run through the production source analyzer.

Decompiler behavior tests check multiple-result counts including trailing nils, table writes, metamethod order, tail and ordinary calls, errors on selected inputs, numeric loops and independently instantiated captures. These are finite observations. Debug names, full diagnostic strings, resource consumption and debug-hook traces fall outside the comparison. No formal Lua equivalence certificate was issued.

See [the regression cases](../tests/eclipse-regression.mjs), [the runtime oracles](../tests/eclipse-source.mjs), and the candidate seed logs under [verification/eclipse](../verification/eclipse).
