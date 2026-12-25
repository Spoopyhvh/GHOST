# GHOST against Ghidra

`compare.py` builds zlib 1.3.1, cJSON 1.7.19 and heatshrink 0.4.1 for ARM64 and x86-64 at `-O0` and `-O2`, strips them, and gives the same files to both tools. All three are now development inputs. See the [independent replay protocol](FRESH_NATIVE.md) for the separate evaluation.

- [RESULTS.md](RESULTS.md): the tables
- [RESULTS.json](RESULTS.json): every function, without its text, and the versions
- [FIVE.md](FIVE.md): five functions side by side

RESULTS and FIVE describe GHOST before its integer operations were modeled. Later runs of the same comparison are kept apart:

| | tested | GHOST matches | Ghidra matches | both compile | GHOST wrong | Ghidra wrong |
|---|---:|---:|---:|---:|---:|---:|
| Three libraries, before | 989 | 464 | 831 | 471 | 9 (1.9%) | 42 (8.9%) |
| [ffce79b](after-ffce79b/RESULTS.md) | 989 | 716 | 832 | 714 | 0 (0.0%) | 59 (8.3%) |
| [64a12e8](after-64a12e8/RESULTS.md) | 989 | 749 | 832 | 747 | 0 (0.0%) | 67 (9.0%) |
| Two held-out libraries, before | 887 | 369 | 558 | 382 | 19 (5.0%) | 73 (19.1%) |
| [ffce79b](after-ffce79b/HELD_OUT.md) | 887 | 631 | 558 | 627 | 10 (1.6%) | 155 (24.7%) |
| [64a12e8](after-64a12e8/HELD_OUT.md) | 887 | 656 | 558 | 651 | 9 (1.4%) | 163 (25.0%) |

The number of functions that both tools compile grows with GHOST, so the rates of different rows are not over the same functions. The held-out libraries are md4c 0.5.2 and libtommath 1.3.0, chosen before the integer work. Only totals were examined for the historical comparisons above. Both libraries have since been used for debugging. Future independent evaluations need fresh libraries.

### Native replay after the historical comparison

On GHOST `e084a16`, three LibTomMath replacements exceeded both the eight-second watchdog and a diagnostic 60-second limit. In each case GHOST listed both return registers for an imported `__udivti3` call. The adapter kept only the low half. Retaining both halves made all three workloads match within the original deadline. This changes how the harness executes recovered calls. The historical tables above remain as recorded.

Six other crashes reproduced consistently in the initial comparison and follow-up. Two x86-64 wrappers omitted an incoming argument forwarded to a callee. Four ARM64 functions contained variadic calls with missing stack arguments. A further x86-64 case, `s_mp_invmod_fast` at `-O2`, crashed on four of five retries. Treat the failure count as variable until that case is resolved.

## Settings

Both tools run with default settings. Ghidra runs headless with its default analyzers and its default decompiler timeout; `GhostExport.java` only writes down what the decompiler returns. GHOST runs with `--best-effort`, which is the output the app shows for functions that are not fully modeled. Nothing is given to either tool except the stripped program.

## How a function is tested

The program is patched so that one function jumps to the recovered one, compiled on its own at `-O1`. The library's workload then runs, and its whole output must equal the original's. Before that, the function is replaced by one that returns a constant. If the workload does not notice, the function is not counted.

A match means that the workload saw no difference. It is not a proof of equality.

## Fixing

No recovered function is edited by hand. Each tool gets fixed rewriting rules for its own notation:

| | GHOST | Ghidra |
|---|---|---|
| Calls to a known address | address from the line's comment | address from the function's name |
| Data | already printed as addresses | names bound to addresses, with Ghidra's types |
| Types | fixed-width types, 128-bit integers | Ghidra's type names; a 16-byte array that holds a register becomes an integer |
| Documented helpers | `raise_divide_error` | `CONCAT`, `SUB`, `ZEXT`, `SEXT`, carry and borrow tests, partial variables |
| Register state at entry | a private stack, with the caller's stack arguments copied above it | not needed |
| Attempts | one | two: calls with Ghidra's own prototypes, then without them |

For imported compiler runtime helpers that return 128-bit integers, the GHOST adapter now captures both halves when the call lists both ABI return registers. Ordinary calls can list extra registers that the callee may overwrite, so the adapter retains the original single-result rule for them. Watchdog timeouts count as failed replacements and are labeled separately from a child returning 97.

An operation that a tool prints without a stated meaning is left undefined, so the function does not compile. GHOST's `__trap();` on a `leave.trap` line has a defined stop effect. The adapter uses a compiler trap, so reaching it fails the replay. Unresolved operations include GHOST's other undocumented names beginning with `__` and Ghidra's processor operations such as `NEON_uqsub`.

SIMD arguments use a separate register bank in both native ABIs. The adapter keeps holes in that bank and uses Clang vector types at call boundaries. For call-free bodies it can publish the first SIMD register alongside the integer return using Clang register constraints. A nested call can overwrite that register. A fresh definition can survive a structured `if` only when it reaches the return on both paths. Jump targets and unrecognized blocks reset this evidence. These rules replay machine state. They do not establish a source-level return type.

The private stack reserves at least 16 KiB. Known stack offsets and slots can increase the size to include 512 bytes above entry and 128 bytes below the deepest observed offset. An inferred size above 1 MiB stops compilation. Dynamic offsets can still exceed the known range.

Two ARM64 entry shims handle limited cases where a compiler helper uses additional registers.

- A tail helper that needs extra inputs solely from x19 through x28 can take their actual values before the C prologue.
- A straight-line leaf with extra register inputs can use a register snapshot when every instruction is represented, each destination matches its emitted assignment and there are no stack, link or flag dependencies. The shim preserves untouched registers and writes back the recovered results. It cannot recover an operation absent from the emitted code.

The normal entry shim uses x16 and x17. A body requiring their original values cannot use the snapshot. The [outlined helper analysis](../../verification/best-effort/arm64-outlines.md) records the remaining limitations. The adapter tests under `tests/ghidra_compare/test_*.py` include deliberately incorrect stores and return values.

## What to keep in mind

- The two outputs aim at different things. GHOST prints one line for each effect of an instruction and marks what it does not know. Ghidra prints simplified C, and does not mark a guessed call or type.
- Nearly half of Ghidra's wrong results (66 of 145) call a library function with the wrong number of arguments. On ARM64 there is often one too many: `x8` is passed as a first argument that does not exist. Others leave out arguments that are still in their registers from the entry. Some of the rest print a structure on the stack as separate variables. Its optional Decompiler Parameter ID analyzer may help with the calls. That was not tested.
- Six of Ghidra's failures return a narrower type than the source, and the caller reads the full register. GHOST cannot fail that way, since it returns a whole register everywhere.
- GHOST has no types. Its arguments and results all count as 64-bit unsigned integers, so `kind and width` only counts the places where that is right.
- GHOST's 9 failures at run time are all in functions with calls. In 6 of them the output says that a call may have further arguments. In the other 3 (`deflateInit_` for x86-64 at both levels, and `cJSON_Version` for x86-64 at `-O2`) arguments passed on the stack are missing from the call, and the output does not say so.
- The library functions are called from a workload written for this comparison. Three libraries say little about other kinds of programs.
