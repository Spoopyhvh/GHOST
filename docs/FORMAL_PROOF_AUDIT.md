# Formal proof audit (GHOST 9.1)

Independent audit of `ghost_proof_compare_functions`, `ghost_proof_compare_expressions`, `ghost_sym_explore_decision_tree` and `ghost_proof_compare_memory_effects` as shipped in 9.0 (`fc4e964`). Treats proof soundness as a security requirement: a `proven-equivalent` result must never be returned for functions that differ.

## Verdict

| Question | Result |
|---|---|
| Does 9.0 re-lift the approved original bytes before trusting persisted IR/SSA? | **Yes, confirmed.** `server/proof-capture.mjs` reads the approved BLOB, checks its SHA-256, recomputes the project ID from mode, slice, budget and bytes, re-runs GhostCLI, requires one executable section, deep-compares IR/SSA/references/widths, and returns the *fresh* lift to the translator. |
| Can a persisted or cached analysis bypass instruction evidence? | **No** (tested). Coherently forged IR+SSA, altered source bytes with a stale digest, and altered bytes with an updated digest all return `unsupported`. |
| Can two different functions be certified equivalent? | **Yes in 9.0 (CA-01, Critical). No counterexample after the 9.1 fix** across 5,640 generated pairs. |
| Are inconclusive or unsupported results ever reported as proofs? | No. Unknown solver results, empty or contradictory domains and translation failures return `inconclusive` or `unsupported` (existing tests plus 67 inconclusive results observed in the campaigns, none reported as proofs). |
| Is the solver runtime reliable under load? | **No in 9.0** (CA-02 memory exhaustion, CA-08 process abort). Repaired in 9.1. |

## CA-01: low-word projection certified as a full proof

GhostCore lifts a function in a low 32-bit projection unless an instruction needs 64 bits (`semantic.valueBits`). The 9.0 translator compared that projection directly and labelled the result `proven-equivalent ... at 32 bits`. On ARM64 and x86-64 the return register is 64 bits wide, so functions that agree only on the low word were certified equivalent.

Reproduction on the checkpoint, through MCP with full source re-lift:

```
ident:    ret                 (returns x0 unchanged)
lowonly:  mov w0, w0 ; ret    (returns zero-extended low word)
status: proven-equivalent     scope: "... at 32 bits"
native:   ident(0x100000000) = 0x100000000, lowonly(0x100000000) = 0
```

The independent campaign rediscovered it on generated C (`return b` vs `return (uint32_t)b`, arm64 -O1). This is the same class as the 8.1 finding GI-02 (different path).

**Repair.** The translator now proves over the full architectural return register. In a narrow projection every accepted register write is a 32-bit write, which zero-extends on both 64-bit ISAs, so the low-word term is zero-extended. An entry register that reaches the return unchanged keeps all 64 bits. The narrow ARM64 decode previously lifted `mov xA, xB` as a 32-bit copy, the one accepted write that was not zero-extending; it now stays opaque in the narrow decode, which promotes the function to the 64-bit projection. Native engine revision 9.1.0 forces stored 9.0 lifts to be refreshed before proofs.

## CA-02 and CA-08: solver runtime

Each proof created a Z3 context (~8.5 MiB of WASM heap). z3-solver frees contexts and terms only from `FinalizationRegistry` callbacks. Two consequences in a long-lived GhostMCP worker:

- **CA-02.** Finalizers ran too rarely; the heap hit Emscripten's 2 GiB limit after about 240 proofs and later requests timed out.
- **CA-08.** When finalizers did run, they ran on the JavaScript thread while a check ran on a Z3 thread, corrupting the shared heap. 5 of 8 bursts of 100 proofs aborted the entire server process.

Reusing one context (an obvious alternative) reproduced the race as `memory access out of bounds`. The repair creates the API with an inert finalization registry, serializes proofs per thread, and deletes each context when its proof settles (`Sources/GhostProof/runtime.mjs`). Memory is flat over thousands of proofs; throughput equals 9.0.

## Evidence

| Test | Purpose | Result on 9.1 |
|---|---|---|
| `tests/claude_audit/proof_projection.mjs` | CA-01 regression through MCP, 7 cases, native counterexample replay on both ISAs | Pass (fails on the checkpoint) |
| `tests/claude_audit/proof_differential.mjs` | Generated rewrite/mutation pairs; every certificate executed natively on 55×55 inputs over the full 64-bit register; every counterexample replayed natively | 5,640 pairs: 2,150 certificates, 1,355 counterexamples, 0 false certificates, 0 bad counterexamples. The checkpoint false-certified 2 distinct pairs in the arm64 -O1 build of seed 0x91f00d (180 pairs). |
| `tests/claude_audit/proof_tamper.mjs` | Forged IR/SSA, altered bytes, altered bytes plus digest | All `unsupported` |
| `tests/claude_audit/proof_resource_leak.mjs` | 1,500 sequential MCP proofs | Pass (checkpoint fails at request 239) |
| `tests/claude_audit/proof_runtime_memory.mjs` | 2,050 in-process proofs and 50 concurrent callers | RSS flat after warm-up |
| Existing `proof`, `memory-proof`, `audit_proof*`, `native_stack_proof`, `ascension_byte_proof` | Prior regressions incl. GI-02/GI-03 | Pass |

## Remaining scope

Authored expression, decision-tree and finite-array specifications are trusted semantic inputs. Native certificates cover straight-line integer returns with confined local stack; branches, calls, external memory and flags-only effects are `unsupported`. A local user who can rewrite both the trusted executables and the workspace is inside the trust boundary.
