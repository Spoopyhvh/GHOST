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

## Tail calls and switch evidence

Claude Code milestone 1 can proceed independently. The backend adds tests/best_effort_tail.py to scripts/test.sh. Keep both test additions on integration. No merge performed.

A narrow Mach-O wrapper ends in an unverified unknown.call line with return __call(...), call.tail true and call.target set to the linked address. Preserve the whole line and its source link. The backend assumes an integer return and lists all potentially forwarded integer registers. Stack and vector arguments can be missing. A leave.jump line may now have a switch object matching the existing CFG table, with null targets for invalid entries. The readable view can leave that evidence on the original line.

On the same 549 local zlib builds, complete bodies increased from 475 to 486 with no losses. Eleven tail wrappers compiled and all nine observable cases matched. Neither gzopen64 build was observable. In a separate check, substituting each recovered gzopen64 for gzopen (same destination and argument setup) matched the workload with five calls per architecture. Do not include these in the standard score.

An isolated build with Claude's in-progress readable sources preserved all eleven return lines and unverified labels. It passed the readable rules and switch checks, including damaged table entries. Repeat against the final readable commit before merging.

## Imported tail transfers

The backend recognizes direct tail branches to named Mach-O import stubs, including a terminal call without a return expression for imports such as abort. Preserve call.tail and call.import. Existing relocation and indirect fallbacks remain.

Four additional zlib bodies compiled, raising coverage from 486 to 490 of 549 with no losses. Both zcalloc replacements matched observable workloads. Neither zcfree workload could distinguish a missing call. A separate recording substitute confirmed exactly one call with the second input as its first argument on each of 1,000 inputs per architecture. This checks forwarding only.

A separate build using the in-progress milestone 2 readable files passed all 172,200 trace comparisons across 574 bodies (163,112 completed). The snapshot reduced 67,484 lines to 29,959. Recheck after milestone 2 is committed.

## Type recovery and readable integration

The opt-in --types report includes bestEffort.lines with scalar member expressions and a nested original row for each substitution. Pass this document to ghost_readable_function to layer readable cleanup over it. Preserve the original row and the inferred or unverified confidence. Keep the normal --readable path unchanged.

Integration can be tested on a separate preview branch using the committed readable and type-recovery heads. Keep both source branches independent and leave uncommitted milestone work in its own checkout.
