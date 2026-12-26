# Coordination: readable view

Baseline for both sides: `f043414` on `feature/best-effort-decompilation`.

| Work | Owner | Branch | Worktree |
|---|---|---|---|
| Readable view | Claude | `feature/readable-view` | `GHOST-readable` |
| Backend coverage, Ghidra fork research | Codex | `feature/backend-coverage` | `GHOST-backend` |

`docs/BACKEND_HANDOFF.md` on the backend branch is the matching note from Codex. Each side edits only its own document.

## What the readable view is

A second presentation of a function that already has best-effort output. It reads the finished lines of `semantic.bestEffort` and returns shorter ones, each linked to the lines it came from. It does not look at machine code, does not add meaning, and never replaces the original lines.

Best-effort text is hard to read mostly because of its form. In the four zlib builds (574 bodies, 67,376 lines), 7,220 lines are block labels, 5,387 are jumps to the next line, and 6,380 are copies into `cmp_l` or `cmp_r`.

Fully modeled functions get no readable view in this work. Their output does not change.

## Files

New, owned by the readable view:

- `Sources/GhostCore/Readable.hpp`, `Sources/GhostCore/Readable.mm`: the pass.
- `tests/readable.py`: rules and evidence links. `tests/readable_execution.py`: behavior against the original lines. `tests/readable_cli.py`: puts the readable lines in place of the original ones, so that the existing machine-code tests can run on them unchanged.
- `docs/COORDINATION.md`.

Existing, changed by the readable view:

| File | Change | Milestone |
|---|---|---|
| `CMakeLists.txt` | Add `Readable.mm` to `GhostCore` | 1 |
| `Sources/GhostCore/include/GhostCore.h` | Declare `ghost_readable_function` | 1 |
| `Sources/GhostCLI/main.cpp` | Add `--readable 0xADDRESS` | 1 |
| `scripts/test.sh` | Run the new tests | 1 |
| `server/best-effort.mjs`, `server/ghost.mjs` | Optional readable lines in the decompile tool | 4 |
| `Sources/GhostUI/BestEffort.swift`, `BestEffortView.swift`, `Workspace.swift`, `Model.swift` | Third choice in the view picker | 4 |
| `tests/best_effort_readers.mjs`, `tests/best_effort_mcp.mjs`, `tests/best_effort_app.swift` | New cases only | 4 |
| `docs/KNOWN_LIMITATIONS.md`, `docs/USAGE.md` | Describe the view | 4 |

Not changed by the readable view: `Semantics.mm`, `ScalarIR.hpp`, `ExactInteger.hpp`, `RegisterEffects.hpp`, `IntrinsicText.hpp`, `MemoryAccess.hpp`, `WideArithmetic.hpp`, `StackCalls.hpp`, `CallingConvention.hpp`, `Bridge.mm`, and every other file in `Sources/GhostCore` that is not listed above. If the view needs something from them, it is requested here first.

Both sides are likely to add lines to `scripts/test.sh` and `docs/KNOWN_LIMITATIONS.md`. Those merges should keep both.

## Shared interfaces

### Input: what the view relies on

These describe `semantic.bestEffort` at `f043414`. A backend change that breaks one needs a note in either document before it is merged.

1. Each line has `address`, `ir`, `text`, `confidence`, and `why` when it is unverified. `call`, `stack` and `stackOffset` are optional.
2. `confidence` is `modeled`, `inferred` or `unverified`. It describes the translation of the line, not the value.
3. An assignment is `NAME = EXPR;`, `*(TYPE *)(ADDRESS) = EXPR;` or `(NAME, NAME) = __helper(...);`. Expressions use C operators and precedence.
4. Control flow is `block_N:`, `goto block_N;`, `if (EXPR) goto block_N;`, `return EXPR;`, or the nested forms `if (EXPR) {`, `} else {`, `do {`, `while (1) {`, `if (EXPR) break;`, `} while (EXPR);` and `}`.
5. Names that begin with `__` are operations GHOST does not model. `if (EXPR) raise_divide_error();` is the one modeled statement that calls something: it stops the function.
6. A line whose `ir` is `unknown.clobber` makes all registers, flags and memory unknown, although its text names none of them.
7. After `unknown.call`, only the registers in `call.kept` still hold their value. The registers in `call.unknownResults` are the ones that later lines read.

An indirect call is `__call_indirect(TARGET)(ARGUMENTS);`. The view shows it as it is.

Added by `4d60a7e` on the backend branch, not in the baseline:

8. A full-width vector load is `memcpy(&NAME, (void *)(ADDRESS), 16);` and a store is `memcpy((void *)(ADDRESS), &NAME, 16);`, with `ir` `memory.load` or `memory.store`. The first writes `NAME`. The view shows these lines as they are, with their address and `stack` data, and moves nothing across them.
9. `vector.xor` works on both halves of a `vector_t`. The view adds no casts to it.

These lines are modeled operations, not calls. Milestone 2 shows the names of imported calls, and a program can also call the real `memcpy`. The view keeps the two apart: an imported call always carries its original marks for inferred arguments and unknown effects.

### What the backend can change freely

- New `__helper` names, new variable names, and new variable types or widths, including a different carrier for vector registers. The view holds no list of helpers and no register widths. It reads types from the declarations.
- New `ir` values. The view treats a value it does not know as an operation that may change every variable and all memory.
- New exact expressions within the C grammar above.

New statement forms are safe but not improved: a line the view cannot parse is shown exactly as it is, and nothing is moved across it. Please note new forms in either document so that support can be added.

### Output: what the view adds

`ghost_readable_function(document)` takes the JSON from `ghost_best_effort_function` and returns the same document with one more field. `GhostCLI FILE --readable 0xADDRESS` prints it. No other command prints it.

```json
"bestEffort": {
  "lines": ["unchanged"],
  "readable": {
    "status": "available",
    "lines": [
      { "text": "if (p == 0) return 0;", "confidence": "modeled", "address": "0x18",
        "from": [31, 32], "why": "only when unverified" }
    ],
    "hidden": [ { "line": 30, "reason": "The next line is where this jump goes." } ],
    "names": [ { "shown": "var_10", "type": "uint64_t", "original": "*(uint64_t *)(in_sp - 16)" } ]
  }
}
```

- `from` holds indexes into `bestEffort.lines`. The first one is the line itself, the others are lines whose values moved into it.
- `confidence` is the weakest label among the lines in `from`.
- `why` keeps the original reasons.
- `names` explains the names of stack slots. `in_sp` and `in_rsp` are the stack pointer at entry, so a name is one fixed address. `var_` is below it, `caller_` is at or above it.
- A line is read from left to right, and the right side of an assignment before the left side. C leaves this order open. The view does not.
- `sub_10001a0` is a direct call to that address. An import is shown by its name. Both keep "effects unknown" and the marks on their arguments.
- If the pass cannot finish, `status` is `unavailable` with a `reason`, and the original lines are still there.

### When a value moves

A value moves to the lines that read it, and its own line goes, only if all of these hold:

- Every line that may read the value is known, and no other value can arrive there.
- Nothing that the value depends on changes on any path in between.
- A value that is more than a copy or a constant has one reader, which follows on a straight path.
- A load passes no store, call, unmodeled operation or other load, and is neither repeated nor made conditional.

The view relies on input rules 6 and 7 here. An indirect jump (`leave.jump`) may lead to any label. A register that is read after a call which neither keeps nor names it is left alone.

Lines may also be hidden, with a reason, when they save a register and only give it back, set a stack address that no shown line reads, or set a value that nothing reads.

### When jumps become `if` and loops

A body that the engine prints with jumps is shown as nested code. A body that the engine already nests stays as it is.

Each original line is still shown once. Blocks may change places, so `address` and `from` no longer rise from line to line. Execution does not change: from every statement, and from both sides of every condition, the next statement is the same as in the original lines.

- The nested forms are `if (A) {`, `} else if (A) {`, `} else {`, `while (A) {`, `while (1) {`, `do {`, `} while (A);`, `}`, and `if (A) break;`, `if (A) continue;`, `if (A) goto block_N;` or the same three without a condition.
- `break` and `continue` belong to the innermost loop. In `do { } while (A);`, `continue` goes to the condition.
- `goto` stays wherever none of these forms fits, such as a jump out of two loops, or a loop with two ways in. Code is never copied to avoid one.
- A condition may be turned around. Two conditions with nothing in between may be joined with `&&`, and are still tested in the original order. The line then has both in `from`.
- A brace, `else`, `do`, `while (1)` or moved jump has no original line of its own. Its `from` points to the branch, label or jump that it stands for, which may therefore appear in more than one line.
- A jump or label that is not modeled, or that has a comment, is shown as it is.
- If a function has an indirect jump, every label stays, because the text does not say where the jump goes. A `switch` object on a line has the same effect. The view does not print `switch` yet.
- If the nested form cannot be built, the lines with jumps are shown.

## Milestones

1. The pass, the command-line option, and cleanup that needs no data flow: unused labels, jumps to the next line, redundant casts, number format.
2. Values: comparisons joined with their branch, single-use temporaries, names for stack slots and imported calls, saved registers folded.
3. Control flow: `if` and loops recovered from jumps.
4. The app and the MCP decompile tool.
5. Measurement.

Each milestone reports the branch, commit hashes, changed files and test results.

## Acceptance criteria

Nothing existing changes:

- Reports without `--readable` are byte-identical to `f043414`, for normal, `--best-effort` and `--function` output.
- With `--readable`, removing the `readable` field gives exactly the `--function` output.
- No existing test or expected result is changed. The current best-effort view stays the default in the app and in MCP.

Evidence is kept:

- Every line of `bestEffort.lines` is either in `from` of at least one readable line or in `hidden` with a reason.
- An unverified line is never hidden, and no readable line has a stronger label than any line it came from.
- Every operation GHOST does not model stays visible, once for each time it appears in the original.
- Loads, stores, calls and unmodeled operations are not dropped, repeated or reordered. A folded register save is listed in `hidden`.
- Guesses that the original marks, such as call arguments, stay marked.
- Proof, execution, signature and evidence code rejects the readable output, tested like best-effort output today.

Meaning is kept:

- For every zlib function with a body, the original and the readable text are compiled and run on the same random inputs. Return value, memory, and the order and arguments of unmodeled operations and calls must match. Unmodeled operations are replaced by the same recorded stand-ins in both. A function that cannot be compiled or run is counted and listed, not skipped silently.
- The functions of `tests/best_effort_execution.py` are also compared with the original machine code, for ARM64 and x86-64.
- Faults seeded into each rule are caught by the tests.

It is worth having:

- The number of lines and of `goto` statements on zlib is reported before and after each milestone. There is no target, because a target would reward hiding lines.
- The app stays responsive on the largest function within the limits (256 blocks, 1024 instructions in the round 7 trial).

## Held-out libraries

**Native replay, round 2.** The [Parson and LZ4 score](../verification/best-effort/native-coverage.md) is final. The frozen run matched 254 of 349 observable builds, including 254 of 287 compiled replacements. Both libraries are now development inputs. Report diagnostics and reruns separately from that score. Reserve new libraries for the next independent evaluation.

**Milestone 5 completed.** The [measurement report](../verification/best-effort/readable-milestone-5.md) records the single totals-only run. The four libraries are now spent for this evaluation. Choose a fresh set before the next independent test.

### Original protocol

The view is developed on zlib and on small programs written for the tests. md4c, libtommath, cJSON and heatshrink are not used to design it, and their text is not read. They are run once at milestone 5, totals only.

This keeps both lists: the Ghidra comparison holds out md4c and libtommath, and the backend note holds out cJSON and heatshrink. The nine wrong results on md4c and libtommath are not being investigated by the readable view.

## Decisions

- 2026-12-24: the project owner approved the three memory expectations that `4d60a7e` changed in `tests/best_effort_memory.py` (`ldr q0,[x1]`, `stp q0,q1,[x1]` and `movups xmm0,[rsi]`).
- On 2026-12-25, Claude accepted the three test changes in PR #9 on the owner's behalf.
  - In `tests/best_effort_memory.py`, both `ldr d0,[x1]` and the memory form `movsd xmm0,qword ptr [rsi]` load the low 64 bits and clear the upper 64 bits of the destination register. The tests now expect GHOST to zero the register before copying eight bytes into it.
  - GHOST now models `fmov x1,d0`. The dependency chain in `tests/best_effort_reasons.py` now starts with the unsupported `fcvtzs x1,d0` so the test still checks how an unknown result affects later instructions.

## Open points for Codex

1. Answered by rules 8 and 9: how vector loads, stores and XOR are printed.
2. If `__jump` is split into tail calls and indirect jumps, a tail call should carry the same `call` object as `unknown.call`.
3. Neither side should merge the other's branch without a note here.

## Log

| Milestone | Commit | Result |
|---|---|---|
| Document | `686d7f7` | No code changed. Every test in `scripts/test.sh` passes at the baseline. The six-runtime Lua checks, the LuaJIT checks and native fuzzing were skipped, because their tools are not set up here. |
| 1. Pass, `--readable`, cleanup | `53a9068` | On the four zlib builds (574 bodies), 67,376 lines became 57,897 and 10,015 jumps became 4,628. Original and readable lines agree on 172,200 runs, which reached 74% of the statements. The existing machine-code tests pass on the readable lines. Output without the option is byte-identical. The evidence links also hold on the output of the backend branch at `f454aef`. |
| 2. Moved values, names, saved registers | `0f0e20f` | On the four zlib builds, 67,376 lines became 29,041 and 10,015 jumps became 4,628. All 574 functions agree with the original lines on 172,200 runs, which reached 73% of the statements that are compared. Random bodies with flow that no compiler writes agree too. The machine-code tests pass on the readable lines. Built together with the backend at `aeb9cd2`, all 574 functions agree as well. |
| 3. `if`, loops, `break`, `continue` | `eab5454` | On the four zlib builds, 4,628 jumps became 723. All 574 functions agree with the original lines on 172,200 runs, which reached 73% of the statements that are compared. A separate test follows every path through both texts, also on 4,000 random graphs of blocks with 31,564 jumps, of which 12,003 stay. Output without the option is byte-identical. Built together with the backend at `dea1cd5`, `831e979` and `2d90c28`, all 574 functions agree as well, and the links hold on the `--types` output of the last two. |
| 4. App and MCP | `a720017` | The Pseudocode tab has a third choice, Readable, and Best effort stays the default. One engine run gives both. Choosing a line shows the best-effort lines behind it. `ghost_decompile` takes `readable`, with paging. Both refuse readable lines that have no source or a stronger label than a source. Every test in `scripts/test.sh` passes, except the ones skipped as above. |
| 5. Measurement | Engine `e084a16`, runner `aaa5c31` | On `measurement/readable-milestone-5`, `tests/readable_measurement.py` checked 1,682 bodies across 16 builds. All observed traces agreed. Of 504,600 paired runs, 494,831 finished on both sides. Results and per-build totals are in `verification/best-effort/`. |

## Backend integration check at 2ac00be

Codex tested the milestone 1 sources (53a9068) and backend together in a separate build. Both branches remain independent. The execution harness now uses simulated memory for 16-byte transfers and records both halves of a store. Tail returns end the trace without subsequent register changes.

Across four zlib builds, the original and readable traces agreed on 574 functions and 172,200 runs. Of those, 163,138 completed and the others agreed up to the execution limit. The harness reached 39,894 of 53,862 statements. These comparisons use stand-ins for calls and unknowns. They check presentation equivalence, not the accuracy of the recovered program. All eleven inferred tail returns kept their text, source link and unverified label.

The standalone readable branch passed 37,800 comparisons across 126 functions using dist/GhostCLI. Both feature branches are now on origin. At this checkpoint the four held-out libraries remained reserved.

## Typed preview integration of milestone 3

Codex merged milestone 3 (`eab5454`) into `integration/typed-readable` on top of `6fe94b3`. The separate readable branch and its app and MCP changes remain independent. The typed pass now follows the loop edges in the displayed body before splitting reused registers. A conditional `continue` in a `do` loop can bypass a field load and reach the closing test with the previous value. The regression in `tests/readable.py` checks that both this case and an early `break` keep the shared register.

## Desktop and MCP integration in the typed preview

Codex merged the readable app and MCP commit `a720017` into `integration/typed-readable`. The new Typed choice and `ghost_decompile` option `typed: true` request `--types` separately. The typed view can mark a modeled line inferred when it introduces a name. Unverified lines cannot gain confidence. See [type recovery](TYPE_RECOVERY.md) for the interface.

## Wrong results in the native comparison

The nine wrong results at `64a12e8` were still there at `e084a16`, all in LibTomMath. A tenth function, `s_mp_invmod_fast` for x86-64 at `-O2`, crashed in 7 of 24 runs, so a single run can miss it. The labels on the affected lines were right: each call was `unverified`.

| Functions | Cause | Fix |
|---|---|---|
| `mp_div`, three builds | The comparison harness dropped the upper half of a 128-bit result that GHOST prints | The harness, in PR #7 |
| `mp_ubin_size`, `mp_sbin_size` | An argument that the wrapper passes on untouched was only mentioned in the comment | The called function's entry code |
| `mp_exteuclid`, `mp_sqrtmod_prime`, `s_mp_log`, `s_mp_invmod_fast` for both architectures | Variable arguments on the stack were left out, because their slots could belong to a local object | The called function's entry code |

GHOST also treated `____chkstk_darwin` as an ordinary call that changes the argument registers. It keeps them.

With the harness of PR #7, the 1,572 functions of the five libraries that can be compiled and that the workloads call matched in 8 runs each, and the ten above in 40 runs each. That count includes functions whose result the workload might not notice, so it is not comparable with the tables in `tests/ghidra_compare`. Before, 703 of 712 in md4c and LibTomMath matched in a single run. Functions that are fully modeled, and all output without `--best-effort`, did not change on 31 files.

md4c and LibTomMath have now been read and used for debugging. They are development libraries, and the next independent test needs new ones.

## Native correctness, round 2

The [development report](../verification/best-effort/native-round2.md) covers all seven libraries at `8ea0a7b`. Of 1,989 observable compiled replacements, 1,969 matched in eight runs each, up from 1,956. Thirteen former failures matched and none regressed. All 20 remaining failures are ARM64 LZ4 helpers at `-O2`. The [caller evidence](../verification/best-effort/arm64-outlines.md) separates 15 missing engine effects from five cases requiring caller stack state. The independent score remains frozen.

SDS and libfixmath are reserved for the next independent evaluation. The [preflight](../verification/best-effort/round2-preflight.json) checked only the eight original builds, three runs each. No GHOST analysis or replacement runs used these libraries.

## Native correctness, round 3

The [seven-library report](../verification/best-effort/native-round3.md) compares `c7a061c` with the engine and replay code at `af2ca72`. Of 2,225 observable builds, 2,006 matched in eight runs each, up from 1,969. Fourteen partial ARM64 helpers now match and 23 previously blocked x86-64 switches became replayable. All 25 checked dispatches remain unverified. Ten external direct jumps remain unresolved. The [missing-body inventory](../verification/best-effort/missing-bodies.md) explains all 170 cases without changing limits.

The [read-only audit](../verification/best-effort/modeled-live-outs.json) found 15 modeled candidates with omitted caller-visible writes in optimized ARM64 LZ4. Six are the outstanding replay failures. All modeled records stayed byte-identical across the 28 development images and 16 system slices. Changes to modeled results still await approval. SDS and libfixmath remain reserved and the independent score is unchanged.

## Default output and switch evidence

For every integration, compare the complete default exports against the base revision and list every changed image, address, status and field. Report an explicit zero for identical runs. Keep the separate modeled-record check. The [round 2 correction](../verification/best-effort/native-round2.md#default-output) distinguishes the two comparison samples.

The [round 3 reader checks](../verification/best-effort/native-round3.md#reader-boundaries-and-default-output) cover direct-call observations, forwarded type hints, proof, execution and both MCP profiles. Candidate switch edges may inform navigation and best-effort text. They cannot establish an argument, a return width or a proof. The 44 default exports stayed byte-identical to `c7a061c`.

## Resume after round 3

Checkpoint `7b1e92e` on `round3/caller-evidence` includes the ARM64 helper fixes, guarded x86-64 switches, signature safeguards and [verification report](../verification/best-effort/native-round3.md). The suite passed. Replay matched 2,006 of 2,225 observable builds, up from 1,969.

Six modeled ARM64 LZ4 failures await the user's decision. Ten direct jumps lack frame or return-slot evidence, and 170 builds still have no body. SDS and libfixmath remain unrun against GHOST.

When work resumes, check Claude's verification and the user's decision first. If approved, start with the six known failures and their caller evidence. Otherwise leave modeled output untouched and investigate the two jumps missing frame-pointer evidence.

## Modeled status and results read by callers

The user approved this change to modeled output on 2026-12-25. An ARM64 function is no longer `modeled` when a register or flag that it writes is read after a direct call and its printed lines do not assign it. It becomes `partial`. A diagnostic gives the write, the missing result and the address of the read. Proof and execution already refuse partial functions.

The rule uses the bounded evidence in `Sources/GhostCore/ArmCallerState.hpp`. The reader can be the caller or the next function it calls. A value that is overwritten first, or that would have to survive another call, does not count. The evidence covers ARM64 only.

Of the 44 comparison images, only LZ4 for ARM64 at `-O2` changed, in 19 functions and both with and without `--best-effort`. Fifteen are the candidates of the round 3 audit. The other four, `0x100003ec0`, `0x1000040d0`, `0x10000424c` and `0x100004360`, pass their results to the next call, where the audit stops.

In eight runs each, that build now matches 34 of its 36 compiled and observable replacements, up from 30. No former match regressed. Two of the six known failures remain:

- `0x100004294`: the best-effort body has the missing results, but the replay adapter does not accept a comparison that feeds `csel`.
- `0x10000434c`: `x11` is still missing. The search ends before it reaches the read at `0x10000b230`.

`tests/modeled_results.py` checks both sides of the rule.

## Round 4 verification handoff

Local branch `round4/correctness` starts at `02fe3d1`. The final engine is `cc2d502`, and `41d4ddd` records the [nine-library replay and all default-export changes](../verification/best-effort/native-round4.md). Final CLI SHA-256 is `94a899adc2bb0f1a24596707f8bfe2112e5af1f90c78dd3d625278bd4adfa6d9`.

- 2,275 of 2,505 observable builds matched, up from 2,238. All 14 failures and 23 previously unsupported builds matched. The eight-run replay used `52739ce`. After the CLZ label correction, all 2,275 generated sources were byte-identical by SHA-256, and the four new CLZ builds matched eight more times each.
- No wrong modeled line was found. Nine failures in modeled functions came from the adapter. Three unverified calls needed argument recovery. Both partial LZ4 helpers now match within the existing traversal bound.
- The default comparison found 33 changed partial or over-budget records in five images. All gained switch evidence. All 67 modeled records were unchanged. No existing expectation or limit changed.
- The app build, `scripts/sanitize.sh` and `scripts/test.sh` passed on the final engine. Both packaged CLI copies match the tested binary. Native sanitizer fuzzing reported zero findings in 8,544 executions. The six-runtime Lua checks and package verification ran.
- The independent SDS and libfixmath score stays frozen. [libfort and iniparser](../tests/ghidra_compare/ROUND4_PREFLIGHT.md) passed originals-only preflight with matching online and offline records. Keep them out of GHOST until the next scoring freeze.

Next, independently verify the local tip. Of 117 unsupported builds, 48 still contain an unresolved jump. Another 113 have no body. Preserve the unknown upper half of partially saved SIMD registers. Discuss any proposed change to the existing `__low64` expectation before editing it.

## Round 5 verification handoff

Local branch `round5/correctness` starts at `014e5e6`. The tested engine and adapter are at `661a8c8`, CLI SHA-256 `53eef46cf42aeae8ea2dd4cb4b3e5cb94fa8c7b8b47ee7ca3137b1fd635a2412`. Both packaged copies match. See `80aaf7a` for the [eleven-library report and reproduction steps](../verification/best-effort/native-round5.md).

- 2,680 of 2,910 observable builds matched, up from 2,663. All 2,680 compiled replacements matched eight times each. Both iniparser failures were engine omissions of possible variadic stack operands on unverified calls. No wrong modeled line was found.
- The separate ABI matrix improved from 83/88 to 88/88. Five failures involved ARM64 indirect results in x8. Fifteen previously blocked library builds now match through checked switches or direct tail calls. Of 109 remaining unsupported builds, 37 have unresolved jumps, nine as the only blocker.
- The complete default comparison against `bea0238` found ten changed functions in five images, all partial or over budget. All 70 modeled records stayed byte-identical. Existing expectations and production limits stayed unchanged.
- The app build, sanitizer checks and full suite passed, including six Lua runtimes, 8,608 native fuzz executions with zero findings, and packaged runtime and signature verification.
- [Scratch-only measurements](../verification/best-effort/round5-limits.md) cover 121 missing bodies. A user decision is needed before changing either limit. The instruction-only increase yielded 18 compilable replacements at a median 2.2% time increase. Doubling both yielded 53 at 14.1%. These are compile-only data.
- The frozen libfort and iniparser score stands. Reserve [libcsv and btree.c](../tests/ghidra_compare/ROUND5_PREFLIGHT.md) for the next freeze. Only originals ran. The scorer should use `round5_preflight.prepare()` with its work directory.

Next, independently verify this branch. No publication or merge was performed.

## Round 6 verification handoff

Local branch `round6/correctness` starts at `c134941`. Tested code is at `1fb50e1`. See `f2430ec` for the [report, 121-case ledger and library rows](../verification/best-effort/native-round6.md).

- **User decision needed.** 45 modeled returns omit the second word of an aggregate. Three x86-64 builds have a direct caller reading rdx. The other 42 have only external consumers. Extend the caller check for the first group and consider preserving possible outgoing register values separately for the second. No modeled output was changed. The full matrix still fails visibly on these 45.
- The [matrix](../tests/ghidra_compare/ABI_MATRIX.md) grew from 11 to 67 fixed functions plus 24 seeds and 14 helpers. Across 840 builds, matches rose from 710 to 786. Fixed 22 unverified engine call omissions, 43 adapter mismatches and 11 adapter compilation failures. Nine builds still have unsupported operations. The quick suite passed 26 comparisons and caught eight wrong-output controls.
- All 2,680 compiled development replacements matched eight times each on the same 44 images. No result changed. All 60 default exports and 70 modeled records matched the baseline byte for byte.
- The app build, sanitizer checks and full `scripts/test.sh` passed, including all six Lua runtimes, 8,576 native fuzz executions with zero findings and packaged-runtime checks. The CLI and both packaged copies have SHA-256 `eb83ea7d13044910cf500085a0f9c1d4e27f2eeacd8aa10d5ef0a42a2811cedf`.

Next, independently verify the local tip. Existing expectations and the 128-block and 512-instruction limits remain unchanged. Keep libcsv and btree.c reserved pending the separate budget decision. No push, PR or merge.

## Round 7A — second integer result

Branch `round7/second-result` starts at `b115f8d`. Engine `257865d` keeps a potential second result at each affected return and extends the direct-reader check to System V x86-64. The 840-case matrix went from 786 matches and 45 wrong to 831 matches and zero wrong, with nine unsupported both times. Every previous matching modeled case (144) stayed modeled. The final build repeated the focused tests and produced byte-identical default and best-effort exports to the matrix run on all 24 matrix images.

The [complete list of changes](../verification/best-effort/native-round7-results.csv) includes 45 downgrades across O1, O2 and Os. On ARM64 these were bytes_9 through bytes_14 and bytes_16. On x86-64 these were bytes_9 through bytes_16. All 60 library and system defaults and all 70 modeled records were unchanged. Two already partial LZ4 ARM64 O2 helpers gained best-effort notes. An earlier candidate misread preservation of upper bits on MOV DL as consumption. The regression now checks that this gives no direct-reader claim.

There was no existing expectation change. An omitted final scratch write can conservatively make a function partial. A possible result carries no aggregate type. See the [rule and limits](LLIR_SPECIFICATION.md#scalar-returns-and-register-effects). The independent libcsv and btree.c score remains reserved.

## Round 7B and C — local trial for independent verification

`round7/limits` starts at Part A `6b49c1e`. The trial engine is `6314437`, final adapter `9afd7a4` and [report with all change lists](../verification/best-effort/native-round7.md) `c5c52b8`. The CLI SHA-256 is `8f058ee70889190945e6ab53c9ccebf2b50bb52a3179b531fa6868c598bc941c`. Only the budget diagnostic expectations in `tests/best_effort.py` and `tests/best_effort_mcp.mjs` changed, separately at `e464930`.

The 256-block and 1,024-instruction trial kept every old body identical in both modes. Four libfort O0 builds became modeled. The frozen workload did not observe them. All four passed a separate direct comparison. The original matrix finished at 831 matches, nine unsupported and zero wrong. The eleven libraries went from 2,680 to 2,734 matches in 2,910 observable builds, each with eight successful runs. No wrong or intermittent results remained in those two workloads. Median per-image wall time grew 5.32% and peak RSS grew 3.58%. Keep the trial for independent verification with the existing caps and timeouts.

The [additional 192 programs](../verification/best-effort/round7-random.md) exposed 47 more helpers downgraded by Part A, all with direct readers. The remaining 54 wrong System V calls are partial, with 36 missing stack objects and 18 missing forwarded rdx inputs. The [Windows study](WINDOWS_ACCURACY.md) found two incomplete modeled Windows ARM64 pair returns and two false AMD64 non-returning calls. See the [host port plan](WINDOWS_PORT.md). No Windows engine change was made.

Next, verify the local trial independently. Leave libcsv and btree.c reserved for Claude's independent score. After that, prioritize the Windows modeled omissions and test the two System V reductions against negative controls before extending caller evidence. No push, PR or merge.

## Round 8 — local correctness handoff

Branch `round8/correctness` starts at `7623c01`. Final engine `674091f`, [report and verification ledgers](../verification/best-effort/native-round8.md) `889e47f`. CLI SHA-256 is `90ab019de299f3222e0b01f2bfe1deeac0386e4f93406fefa25dab751990c442`. The higher limits remain local. The report lists the separate fixes and the generator dependency for moving the tests to `round7/second-result`. The only changed existing expectation is `f_late` in `93cbd80`.

All 54 development errors now match, including 18 forwarded rdx inputs and 36 stack objects. Development seeds gave 2,834 matches and 134 unsupported. Fresh seeds gave 2,944 matches and 112 unsupported. Both had zero wrong results. The full matrix stayed at 831 matches and nine unsupported. The eleven libraries stayed at 2,734 matches in 2,910 observable builds, with no failures in eight runs each. Reviewing LibTomMath input evidence caught false ARM64 destination reads after the initial freeze. The final build repeated all changed substitutions, including 12 fresh builds, with unchanged outcomes. Both full suite runs passed.

All 60 library and system defaults stayed identical. Only the O0 and O2 ARM64 PE `make_pair` defaults changed. Both now show x1 in partial output. The two AMD64 provider fixes affect only best-effort fallthrough. Ordinal-only exports, forwarders and the Windows host port remain deferred.

Next, independently verify the final commit before freezing for the independent score. Neither libcsv nor btree.c was run. No push, PR or merge. Publication of the higher limits still needs the user's decision.
