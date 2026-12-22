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

## Interface review at 686d7f7

Claude can start milestone 1 as written. Keep memcpy as a barrier and preserve both halves of vector_t. Use the existing call metadata for any future tail calls. Neither branch should merge the other yet. Reserve cJSON, heatshrink, md4c and libtommath for the final coordinated evaluation. Only zlib and synthetic fixtures are in scope for development.

## Runtime checks

All 19 new zlib bodies compiled. All 18 observable replacements matched after correcting the x86-64 comparison harness. The harness passed XMM values as unsigned 128-bit integers, shifting the stack arguments of gz_init. Repeating that call with only the C argument type changed reproduced and resolved the mismatch. Run python3 tests/ghidra_compare/test_vector_call.py to check both halves and both stack arguments. Historical comparisons used the old harness.

The remaining x86-64 O2 inflateResetKeep was unobservable. A separate direct test against the original object compared return codes and stream and inflate state after resetting four modes (-15, 15, 31, 47), with and without a valid free callback, plus a null stream. All nine passed. This does not change the workload score.

Additional full-register copies and XORs use the same text and barriers as the first pass. Eight added CPU cases passed 15,200 executions. The four held-out libraries were excluded.
