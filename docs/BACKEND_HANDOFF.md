# Backend coordination

Codex owns feature/backend-coverage from f043414 in GHOST-backend.
Claude owns feature/readable-view in GHOST-readable and its COORDINATION.md.
Keep presentation independent of register widths and helper spellings. Preserve the original evidence and default output. Flag shared emitter changes before editing.

## First candidate

In tests/ghidra_compare/after-64a12e8/RESULTS.json, 11 of 549 zlib function builds list exactly __xorps and __movups_store128 as unknowns. Three others list just __movups_load128 and __movups_store128. These counts describe blockers, not guaranteed gains. Check operand forms before selecting exact cases.

Review RegisterEffects.hpp, IntrinsicText.hpp and ExactInteger.hpp in Sources/GhostCore before changing carrier representation. Coordinate any new output syntax with the readable view. Test both 64-bit halves, unaligned addresses, aliasing, and unsupported forms on synthetic inputs. Compare zlib results with the baseline and retain explicit unknowns for unmodeled effects.

Separately, 17 zlib builds list only __jump. Distinguish tail calls from indirect jumps before assigning semantics. Keep cJSON and heatshrink held out.

## First pass and readable view contract

The backend now prints modeled calls to memcpy for full-width memory.load and memory.store lines. This extends point 5 of the readable view contract. For example, memcpy(&xmm0, (void *)(rdi), 16) writes xmm0 and reads memory. The reverse writes memory. Preserve these lines as opaque barriers, including their addresses and stack metadata. Keep both halves of vector_t in vector.xor expressions. Do not introduce scalar casts.

On the same four local zlib binaries the baseline and new CLI produced 456 and 475 complete bodies respectively across 549 function builds. No previously complete body became incomplete. All addresses matched text symbols in the corresponding full binaries. The local binaries differ in hash from the archived run. These are counts of bodies without unknown helpers, not runtime accuracy results.
