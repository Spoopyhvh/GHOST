# Semantic correctness report

## GHOST 9.1 independent audit

### Native decompiler

New held-out corpus: `tests/claude_audit/native_differential.py` generates scalar C functions that were not available to the previous implementation agent (mixed 32/64-bit, signed and unsigned, narrowing and widening casts, constant shifts, `~` and unary minus, comparison-driven ternaries, nested `if`, bounded loops, local spills at -O0). Each function is compiled for arm64 and x86-64 at -O0, -O1, -O2 and -Os. Every reconstruction GHOST marks `modeled` is compiled as C and executed against the native function (x86-64 under Rosetta) on about 470 inputs: boundary values (0, 1, 0x7f, 0x80, 0xff, 0x7fffffff, 0x80000000, 0xffffffff, 2^32, 2^63−1, 2^63, 2^64−1, …), random 64-bit values and small values. The harness itself was mutation-tested: corrupting operators in the emitted reconstructions was detected in 11 and 18 functions respectively.

| Classification (seeds 0x5eed01–04, 400 functions × 8 builds) | Count |
|---|---:|
| Complete and correct | 6,414 |
| Correct but partial (low 32-bit reconstruction of a 64-bit return; all projected bits matched) | 800 |
| Declined (`partial`, no code published, diagnostics name the blocking instruction) | 5,585 |
| Unsupported (no function row) | 1 |
| **Incorrect** | **0** |

The original evaluations were reproduced on 9.1: 20 of 30 builds modeled with 1,280 matching inputs (`tests/audit_native_flow.py`) and 11 of 42 independent C holdout builds correct on their test domain (`tests/ascension_holdout_c.py`). Those suites use 64 inputs per build; the 9.1 campaign uses ~470.

Assessment: the lifter is conservative. Instruction forms outside its model (shifted or extended register operands, `madd`, `neg`, sub-word registers, memory outside a confined frame) are declined rather than approximated. Flag polarity for ARM add/logical producers, x86 carry, shift-count masking, zero extension of 32-bit writes and partial byte writes were each checked against the source and found correct. The one semantic defect found is in how the proof layer *used* the low-word projection (CA-01, see `FORMAL_PROOF_AUDIT.md`), not in the reconstructed code.

### Proofs

5,640 generated function pairs, 0 false certificates after the CA-01 repair. See `FORMAL_PROOF_AUDIT.md`.

### Lua

8,388 simplification edits, 3,556 executions across six runtimes, 0 value or effect differences. See `LUA_VERIFICATION_REPORT.md`.

# Semantic correctness audit

## Native return proofs

The 8.0 SDK server certified two different ARM64 return values as equivalent after a single operation-width field was removed from a disposable project's stored SSA. The original files and decoded instruction IR were intact. One fixture writes the low 32 bits before a 64-bit increment. The other increments its full input. Apple's assembler and a local executable returned 1 and 4294967297 for the input 4294967296.

The translator previously treated missing operation width as a full-width operation. The 8.1 proof path checks the widths, destinations, operand order, latest reaching definitions and final return link against the ordered straight-line instruction IR. Contradictory evidence produces an unsupported result. The MCP handler requires an 8.1.0 analysis for each input. Existing older projects remain readable and can be reanalyzed for a current proof. The report names the return projection width, positional carriers, assumptions and contributing addresses including the return instruction.

A fresh SDK client reproduced the false equivalence on the 8.0 checkout. On the repaired server it observed a difference, rejected damaged evidence, rejected old producers in either position and recovered the difference after the original records were restored. Fixture hashes stayed unchanged. Coordinated corruption of both IR and SSA, whole-function equivalence with external effects and cryptographic attestation of the registry remain outside this check. The audit has no evidence that a clean 8.0 producer spontaneously omitted this field. [Wire test](../tests/audit_proof_mcp.mjs)

## Authored scalar and finite-array proofs

A scalar proof result and a symbolic-tree result previously retained references to mutable caller expressions. A caller changing its assumption from zero to 255 after the check altered the printed premise of a completed proof. The engine now copies bounded, validated proof evidence at translation. An empty tree domain previously yielded a complete status. It now returns inconclusive and identifies unsatisfiable assumptions. The scalar CLI previously accepted a misspelled assumption field and solved the unrestrained problem. It now rejects unknown fields. These changes preserve the MCP schemas.

The held-out suite checked two eight-bit expression comparisons against all 512 input assignments in their combined domains. It replayed a wraparound counterexample with independent integer arithmetic and checked a finite-array inequality witness with ordinary indexed writes. A satisfiable 64-bit multiplication constraint triggered a real Z3 unknown result under the pinned solver limits. The result remained inconclusive. That test permits a future solver to establish the valid identity if it can settle the domain query. The observed unknown establishes fallback behavior and does not identify whether elapsed time or Z3's internal resource counter ended the check. [Held-out proof cases](../tests/audit_proof.mjs)

The existing scalar proofs, finite-array predicates, eager boolean bounds, symbolic finite-domain engine and native stack proof suites also passed on this host. The 256 stack comparisons cover two functions and a fixed grid of eight inputs per argument across two lifted architectures. The host reference is compiled ARM64 C. These checks do not certify arbitrary aliasing, IEEE floating point, global memory or indirect control flow. [Native stack oracle](../tests/native_stack_proof.mjs)

## Reproduction

Build the current checkout with `scripts/build.sh`. Run `node tests/audit_proof.mjs`, `node tests/audit_proof_mcp.mjs`, `node tests/native_stack_proof.mjs`, `node tests/proof.mjs`, `node tests/memory-proof.mjs` and `node tests/scalar-exec.mjs`. Setting `GHOST_AUDIT_ROOT` to a built 8.0 checkout directs the SDK registry test at the old server. It exits nonzero on that version and emits the observed false proof and stale acceptance results in JSON.

## JavaScript scope and WebAssembly return values

Apple Clang compiled an owned function returning the address of the third element of a global array. LLVM associated the encoded immediate 8 with an address relocation against the array. GHOST 8.0 presented 8 as the function's reconstructed return value. The corrected reader uses bounded relocation ranges, keeps the original disassembly, and withholds that function's pseudocode until a linked value exists. A neighboring function in the same object still reconstructs the integer 7. A valid explicit Wasm return now takes the signature's result values from the top of the stack. The implicit final end retains its strict stack-shape check. The Node WebAssembly validator and runtime provided independent references for the owned return fixtures. [Linking convention](https://github.com/WebAssembly/tool-conventions/blob/main/Linking.md#relocation-sections) · [WebAssembly instruction typing](https://webassembly.github.io/spec/core/valid/instructions.html#control-instructions)

The JavaScript analyzer previously linked a switch selector to a later case-local declaration, lost a class static block's variable boundary, and linked a class method's self-reference to its reassignable outer declaration. The corrected binding records distinguish all three environments. Native JavaScript evaluation of the owned fixture yielded 2 for the switch and retained the original class identity after reassignment. Runtime evaluation is limited to that fixed regression fixture. [ECMAScript switch evaluation](https://tc39.es/ecma262/multipage/ecmascript-language-statements-and-declarations.html#sec-switch-statement-runtime-semantics-evaluation) · [Class definition evaluation](https://tc39.es/ecma262/multipage/ecmascript-language-functions-and-classes.html#sec-runtime-semantics-classdefinitionevaluation)

Run `node tests/audit_language_scope.mjs` for nine checks through GhostCLI. The same script can target a built prior release with `GHOST_AUDIT_ROOT`. Old saved language reports preserve their original producer's analysis until reopened and saved with the new engine. [Owned fixture](../fixtures/audit_bindings.mjs) · [Language regression](../tests/audit_language_scope.mjs)

## Native and Lua measurements

The independent native source corpus produced five whole-function reconstructions out of 30 builds. For the remaining 25 the engine reported partial results. All 320 modeled boundary cases agreed with both the original and the independently written oracle. LLVM-derived CFG, dominance and independently walked SSA links provide separate evidence about structural correctness. The native report documents exactly which computations still consume Ghost's normalized register operands. [Native results](NATIVE_AUDIT.md)

Lua inspection preserves original inputs. Reference interpreters executed only a fixed authored fixture in the audit process. A length and branch expression using dialect-dependent string escapes changed the Lua 5.1 result under automatic simplification on 8.0. Automatic analysis now records the ambiguity and retains the source. Explicit dialect analysis keeps its supported fold. Eighteen original, automatic and explicit results were checked across six reference runtimes. The historical 72 supported checks count specific closure, tuple and instruction records. Whole-function regenerated Lua equivalence remains unverified. [Lua regression](../tests/audit_lua.mjs) · [Reference outcomes](../dist/v81/lua-green.json)

A separate source-level holdout exercised dynamic coercion, observable metamethod calls, Boolean short-circuiting, floating-point behavior and multiple return values. Across six runtimes the original, automatic and explicit forms produced 108 checked observations. Eight small owned programs tested signed zero separately. On PUC Lua 5.1.5, deleting a positive-zero constant from unreachable code changed the sign of a later compiled zero and flipped its reciprocal. The old simplifier produced 16 incorrect results in 96 automatic or explicit reconstructions. The repair checked the complete original and candidate syntax trees for constant-pool risk in automatic and 5.1 modes. All 96 reconstructed outputs matched their own runtime’s original afterward. The conservative rule can leave valid programs unsimplified. Lua 5.1 source inspection and value checks still work on those programs. [Source-level ground truth](../fixtures/holdout/lua-values.lua) · [Differential cases](../tests/audit_lua_values.mjs)
