# Semantic correctness audit

## Native return proofs

The 8.0 SDK server certified two different ARM64 return values as equivalent after a single operation-width field was removed from a disposable project's stored SSA. The original files and decoded instruction IR were intact. One fixture writes the low 32 bits before a 64-bit increment. The other increments its full input. Apple's assembler and a local executable returned 1 and 4294967297 for the input 4294967296.

The translator previously treated missing operation width as a full-width operation. The 8.1 proof path checks the widths, destinations, operand order, latest reaching definitions and final return link against the ordered straight-line instruction IR. Contradictory evidence produces an unsupported result. The MCP handler requires an 8.1.0 analysis for each input. Existing older projects remain readable and can be reanalyzed for a current proof. The report names the return projection width, positional carriers, assumptions and contributing addresses including the return instruction.

A fresh SDK client reproduced the false equivalence on the 8.0 checkout. On the repaired server it observed a difference, rejected damaged evidence, rejected old producers in either position and recovered the difference after the original records were restored. Fixture hashes stayed unchanged. Coordinated corruption of both IR and SSA, whole-function equivalence with external effects and cryptographic attestation of the registry remain outside this check. The audit has no evidence that a clean 8.0 producer spontaneously omitted this field. [Wire test](tests/audit_proof_mcp.mjs)

## Authored scalar and finite-array proofs

A scalar proof result and a symbolic-tree result previously retained references to mutable caller expressions. A caller changing its assumption from zero to 255 after the check altered the printed premise of a completed proof. The engine now copies bounded, validated proof evidence at translation. An empty tree domain previously yielded a complete status. It now returns inconclusive and identifies unsatisfiable assumptions. The scalar CLI previously accepted a misspelled assumption field and solved the unrestrained problem. It now rejects unknown fields. These changes preserve the MCP schemas.

The held-out suite checked two eight-bit expression comparisons against all 512 input assignments in their combined domains. It replayed a wraparound counterexample with independent integer arithmetic and checked a finite-array inequality witness with ordinary indexed writes. A satisfiable 64-bit multiplication constraint triggered a real Z3 unknown result under the pinned solver limits. The result remained inconclusive. That test permits a future solver to establish the valid identity if it can settle the domain query. The observed unknown establishes fallback behavior and does not identify whether elapsed time or Z3's internal resource counter ended the check. [Held-out proof cases](tests/audit_proof.mjs)

The existing scalar proofs, finite-array predicates, eager boolean bounds, symbolic finite-domain engine and native stack proof suites also passed on this host. The 256 stack comparisons cover two functions and a fixed grid of eight inputs per argument across two lifted architectures. The host reference is compiled ARM64 C. These checks do not certify arbitrary aliasing, IEEE floating point, global memory or indirect control flow. [Native stack oracle](tests/native_stack_proof.mjs)

## Reproduction

Build the current checkout with `scripts/build.sh`. Run `node tests/audit_proof.mjs`, `node tests/audit_proof_mcp.mjs`, `node tests/native_stack_proof.mjs`, `node tests/proof.mjs`, `node tests/memory-proof.mjs` and `node tests/scalar-exec.mjs`. Setting `GHOST_AUDIT_ROOT` to a built 8.0 checkout directs the SDK registry test at the old server. It exits nonzero on that version and emits the observed false proof and stale acceptance results in JSON.
