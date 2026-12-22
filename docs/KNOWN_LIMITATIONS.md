# Best-effort bodies

- Best-effort output is a reading aid, not evidence. See [the label definitions](LLIR_SPECIFICATION.md#best-effort-bodies).
- A normal report does not contain it, and it is never saved. The Pseudocode tab and `ghost_decompile` with `bestEffort` build it for one function when asked. Other views and MCP tools do not show it. `GhostCLI FILE MODE SLICE LIMIT --function 0xADDRESS` prints one function and `--best-effort` in the same place prints a report with all of them. [What reads a report](../verification/best-effort/report-readers.md)
- The definition of the labels changed when memory was modeled. Do not compare percentages across that change. [Both rules side by side](REAL_WORLD_BENCHMARKS.md#best-effort-bodies)
- An instruction without checked register effects makes every register and all memory unknown after it. Common ones are `movi` and most vector instructions.
- `csinc`, `ccmp`, `ccmn` and `bt` print as intrinsics, and so do byte reversal, bit reversal, leading-zero count, CRC, `xchg` and x86-64 conditions on parity, or on overflow after anything but a multiplication. A body that uses one is not C that compiles.
- Capstone 5.0.6 does not decode the Armv9.5 return-address signing forms (`pacibsppc`, `autibsppc`, `retabsppc` and the related forms, FEAT_PAuth_LR). GHOST decodes those itself. Checked pointer arithmetic (`addpt`, `subpt`, `maddpt`, `msubpt`, FEAT_CPA) is still undecoded and ends the path in arm64e.x1 code.
- Projects saved by an older engine show a request to analyze them again, and best-effort output stays off until then. Their other saved results are shown as they were recorded. Projects from different engine versions cannot be compared, in the app or over MCP, until the older one is analyzed again.
- A listed function start always begins a new instruction, and skipped bytes are marked unknown. If the start itself is data, the function stays in the list without modeled lines. If only zero bytes follow, it says "Listed start, no valid code".
- A report stops at its instruction limit, at most 65,536. The last function is then cut short and `instructionLimitReached` is true. `--function` reads past the limit.
- In zsh (x86-64), the stack offset GHOST tracks in `sub_10001d870` disagrees with the unwind table. The cause is not known. The line is `unverified`.
- A call to a function in the same image is assumed to return, even if that function always exits. Only imports with a documented name end a path.
- Swift can share prologues between functions. The helper moves the stack pointer, which breaks the calling convention. The check against unwind information detects this and makes the offset unknown.
- Stack slots have no names or types, and there is no recovery of structures or arrays.
- Whole bodies are left out of a full report, with a reason, when it would exceed 64 MiB. `--function` still prints them.

# Operation Titan Engineering Preview

The independent C suite has 23 partial variants out of 42. On three zlib modules, 50 of 56 remain partial and every sample-validated build implements the same scalar function. This limits claims about generalization. FP/SIMD states, caller-visible memory, arbitrary pointers, indirect control flow and exceptions remain important blockers.

Typed expressions cover selected integer assignments. Structural verification checks the saved SSA graph. Formal comparison covers the explicitly supported return-register model. Structure observations are local to register lifetimes in reachable ARM64 blocks, and call-site evidence does not establish source arity. General interprocedural type propagation, a transactional structure-layout editor, heap recovery, stripped-image discovery without usable entry metadata and a general switch reconstructor remain open. The declaration editor follows the existing restricted scalar annotation schema.

Paired CLI timings regressed on both profiled objects. No phase-by-phase hardware counter study, proof of complete side-effect equivalence or comparative decompiler quality result against commercial platforms is available. The build is ad hoc signed and has no Developer ID signature or notarization.

# 9.2 additions (Operation Efficiency)

- **Engineering Preview.** Ad hoc signed, not notarized, no Developer ID. Gatekeeper rejects the bundle on other Macs unless the user overrides it.
- **Compact profile is opt-in per client.** Servers started without `--profile` use the stored default, initially `full`, for compatibility with existing clients. The bundled Codex example and the skill use `compact`.
- **Profile changes apply to new servers only.** A running server keeps the catalog its client discovered.
- **Model token usage is not visible to GHOST.** The Efficiency workspace shows measured bytes and estimated tokens (bytes ÷ 4). Real model tokens were measured only through `codex exec --json` in the benchmark harness. Subscription usage is not measured.
- **Codex discovers tools by listing them.** In the installed Codex (code mode), the model listed the catalog in every session even with the skill available, and the skill was listed but never opened in the short benchmark tasks. Compact reduces the listing (8,463 vs 41,631 bytes in context). It does not remove it.
- **Brief budget versus many targets.** `ghost_analyze` with 8 functions at `brief` keeps every function's essential fields and can exceed 4,000 bytes; the result says `truncated` and carries omission references. Budgets are engineering targets, not caps on essential findings.
- **Search scope.** `ghost_search` without a project searches the first 32 approved projects (sorted by ID) and says so. Constant search covers decoded immediates, excluding memory displacements.
- **Heuristic data trace.** For partial functions (no SSA model), `ghost_trace scope:"data"` follows decoded register reads and writes in linear address order. It ignores control flow, memory and calls and is labeled heuristic.
- **Investigation state is read-only over MCP.** `ghost_resume` restores shared investigations and reports changes. Agents cannot create hypotheses or checkpoints over MCP. That remains a local GHOST.app action.
- **Lua reference runtimes.** The six-runtime Lua differential was not rerun for 9.2. Downloading and building the reference interpreters was not permitted in this session. GhostLua is unchanged from 9.1, and its in-repository Lua tests ran.
- **Desktop verification.** The Efficiency workspace was captured from the running app (`dist/v92/desktop/efficiency-workspace.png`), and every control's command was verified by `tests/efficiency/settings.mjs`. Clicking the controls was not automated (no Accessibility permission).
- **Proof throughput.** Compound formal comparisons do more work per request than the legacy tool (function analysis, diff, re-lift and solve) and ran at about 100/s versus about 250/s for the legacy proof tool on synthetic leaves.
- **ChatGPT.** Unchanged from 9.1: no live authorized ChatGPT call. See RELEASE_READINESS.md.
- **Correction to the 9.1 text below.** Proof workers retire after **1,024** solver requests (`server/workers.mjs`, `solverRequestsPerWorker`), not 32. The value was raised in 9.1's final CA-08 fix; the limitation text was not updated then.

# 9.1 additions (independent audit)

- **Native decompiler scope.** Unless an instruction needs 64 bits, native pseudocode describes the low 32 bits of each integer value and return (`valueBits: 32`). A function returning a 64-bit value can therefore be shown with a `uint32_t` result. This is labeled in each function's `scope` field and is correct for that projection, but it is a partial reconstruction of a 64-bit function. The 9.1 differential counts it as correct within the stated projection.
- **Native proofs** now compare the full architectural return register. Native reports saved by 9.0 (engine revision 9.0.0) must be saved again before `ghost_proof_compare_functions` accepts them. Other tools continue to read them.
- **Proof workers** retire after 32 solver requests to bound Z3 memory. A request that lands on a retiring worker pays one worker start (typically well under a second).
- **Lua simplification** can change the wording of a runtime error message: folding an operand removes the variable or field name Lua prints (for example `field 'k3'`). The error, its line and all values and side effects are unchanged.
- **Debugger.** `Sources/GhostTrace/fixture.py` drives system LLDB against one SHA-256-pinned bundled fixture. It is a development test, not a product debugger. There is no debugger UI, MCP tool or arbitrary-target launch.
- **Guest execution** is restricted Unicorn emulation of admitted straight-line arithmetic leaves (no branches, calls or syscalls). It is not executable or operating-system emulation.
- **ChatGPT** live use still requires workspace permission for custom MCP servers, Platform `Tunnels Read + Use`, a provisioned tunnel and `tunnel-client`. No live ChatGPT call was made in the 9.1 audit.

# 9.0 operating limits

- Native analysis did not fully model ten of the original thirty builds. The successes project returns and confined frame effects. External aliasing, globals, FP/SIMD, arbitrary calls, recursion and jump tables can remain partial. Structured flow may fall back to labels. Integer carriers and type or signature notes do not establish original source declarations. [Native coverage](DECOMPILER_COVERAGE_REPORT.md)
- Native byte SSA admits initialized, nonescaped local frames. The Z3 native translator supports bounded straight-line return projections. Conditional stack storage was checked independently against machine code and the scalar interpreter. Arbitrary symbolic pointers, external side effects and native path-sensitive certificates remain unresolved. [Formal proof scope](FORMAL_PROOF_SOUNDNESS.md)
- Lua displays reconstructed register and lifetime semantics for supported prototypes. Dynamic cleanup, general table effects and full runnable source reconstruction remain incomplete. Luau decoding remains unsupported. [Lua verification](LUA_SEMANTIC_REPORT.md)
- The optional Unicorn dependency executes narrowly verified freestanding arithmetic leaves with a typed read-only array and one scalar. It remains separate from the self-contained app. The local LLDB command covers one owned launch. General debugger session UI and broad guest loaders remain deferred. [Execution and debugger](EXECUTION_VERIFICATION.md)
- Existing grant origin remains unknown for earlier registries. Effective permissions pause until individual review. Private evidence and investigations retain separate sharing decisions. SQLite backups include private data and require a destination that supports hard links. [Grant review](LEGACY_GRANT_REVIEW.md) · [Backup](STORAGE_AUDIT.md)
- Developer ID, notarization, other macOS versions and live ChatGPT connection remain unverified. The audited macOS build was ad hoc signed. The local loopback bearer does not implement server OAuth or identify individual holders of the same credential. [Packaging](PACKAGING_VERIFICATION.md) · [Account checklist](MCP_VERIFICATION_REPORT.md)

# 8.1 operating limits

- Workspaces migrated by older versions may carry approvals whose origin cannot be reconstructed. Review existing grants in private offline mode before remote access. Prior research records retain their historical analysis. Reanalyze older snapshots from intact originals for native proof use. [Recovery](STORAGE_AUDIT.md)
- The integer and stack model supports a restricted subset. General pointer aliasing, FP/SIMD, indirect flow and structures may yield partial output. A held-out run modeled five of 30 compiled function builds. A bare relocatable address can map to multiple sections. The byte and resolution APIs reject ambiguity. Other address-indexed analyses still lack section-qualified identities. [Native audit](NATIVE_AUDIT.md)
- Derived scalar proofs check consistency between native IR and SSA. They assume a trusted producer and original capture. Arbitrary simultaneous changes to every derived representation are outside certification. An unknown solver result stays inconclusive. [Proof audit](SEMANTIC_CORRECTNESS_REPORT.md)
- Lua source display replaces invalid UTF-8 for presentation. Consult the original bytes for nontext values. Automatic analysis now withholds edits for ambiguous escape semantics and potentially sign-sensitive Lua 5.1 constant pools.
- The shipped scalar interpreter, image-map planner, optional pinned-fixture Unicorn laboratory and fixed LLDB development test provide different capabilities. General OS guest loading and arbitrary host debugging remain unsupported. [Local execution](EXECUTION.md)
- The UI and relocated bundle were tested on one M4 macOS 27.2.1 host. Deployment-target metadata alone establishes no runtime compatibility with an actual macOS 14 host. Ad hoc signing supplies local integrity. Developer ID/notarization, external ChatGPT access, GUI Keychain tests and all-controls desktop coverage remain open. [Release gates](RELEASE_READINESS.md)

# Known limitations

## GHOST 8.0 engineering preview

- The pinned image lab executes freshly compiled freestanding Mach-O images for the repository's own fixture. General user-supplied guest execution, relocation application, host or OS services, and remote execution remain outside the shipped workflow.
- The native stack model proves disjoint, initialized, aligned four- and eight-byte objects in supported leaf frames. Overlapping slices and nonlocal memory remain partial. Native proofs compare a supported straight-line return value over the full architectural return register (64 bits on ARM64 and x86-64, since 9.1). The finite-array solver remains a separate authored specification model.
- The Lua layer records supported capture lifetimes and open tuples, with conservative fallbacks for malformed or ambiguous flow. Cleanup, open table append, general dispatch and Luau remain open.
- The fixed LLDB development script (one SHA-256-pinned owned fixture) reached its breakpoint and watchpoint, stepped, read registers and exited cleanly in the 9.1 audit. It is a test harness, not a product feature: there is no debugger UI, MCP tool or arbitrary-target launch.
- The signed app bundles Node for the supported architecture. The 14.0 deployment target was verified from load commands. Clean startup and tool execution ran on macOS 27.2.1. Other macOS versions and notarization remain unverified.
- Local signed packaging and protocol verification succeeded. Live ChatGPT testing needs an authorized tunnel configuration and account workspace approval.
- Benchmarks cover a small held-out corpus of compiler-controlled objects. Results do not characterize general correctness, function-matching accuracy or large-project resource use.

## Binary and instruction coverage

- Native inputs are limited to 128 MiB. Instruction traversals default to 32,768 decoded instructions and allow up to 65,536. The header flags report traversal truncation. Projects that produce more than 64 MiB of JSON cannot be imported into the registry.
- Mach-O supports 64-bit thin images and common big-endian FAT/FAT64 directories. Symbol tables, LC_FUNCTION_STARTS, LC_MAIN, dylib commands and section relocation records are decoded. Dyld chained imports, export tries, full DWARF type and location expression coverage, legacy thread entry commands and every dylib command variant remain incomplete. A stripped executable can have an incomplete symbol inventory.
- ELF64 supports ordinary section and program tables, symbol and dynamic entries, and raw REL/RELA relocation metadata. Extended section numbering, sectionless executables and relocation application remain open. Relocatable objects can have ambiguous section-relative addresses. The current engine rejects overlapping decoded code ranges.
- PE32/PE32+ cover basic headers, sections, conventional import tables, named exports and base relocation blocks. Delay imports, forwarded-export interpretation, ordinal-only exports, COFF/PDB debugging information and exceptional control flow need more work. PE testing uses small generated images. Real-world Windows coverage is less established than Mach-O coverage.
- Raw mode requires an explicit architecture and assumes a zero load address. ARM64, x86-64, x86-32, A32, Thumb and RISC-V use Capstone. The independent x86-64 decoder recognizes five fixed encodings covering nop, ret, push rbp, pop rbp and mov rbp,rsp. Other encodings return unsupported.
- Strings are printable, NUL-terminated ASCII literals in selected constant sections. Display text is limited to 512 characters and extraction stops at 4,096 strings. Indirect pointer chains, most ARM page-plus-offset sequences, Unicode strings and arbitrary embedded data need further analysis.

## Analysis and presentation

- A function start has an evidence source. A function end is generally an estimated interval. Symbol aliases, thunks, alternate entries and padding can affect the inventory. Confidence describes start evidence. An interval digest can include padding or layout-dependent bytes.
- CFGs and xrefs cover recognized direct flow. Exception edges, jump-table targets, indirect calls and indirect jumps remain unresolved. The UI graph draws up to 256 nodes. The MCP graph supports pagination. Linear and recursive streams may have different boundaries on x86.
- Whole-function output describes a bounded scalar projection. Some functions retain the 2.0 low-32-bit model. Full-width output requires width evidence and a closed model. Many 64-bit operations, SIMD, floating point, external memory, calls and indirect control cannot be reconstructed. A function with a reachable opaque effect receives partial diagnostics. The stack model covers selected disjoint four- and eight-byte objects in ARM64 leaf frames and conventional SysV AMD64 red-zone spills. General memory SSA, ABI-complete signatures, interprocedural propagation, switch and for-loop reconstruction remain open. Structured emission is tested on small hand-written regions and compiler-generated leaf spills.
- A register live at entry is an observed input carrier. Its presence does not prove a source-level parameter. Scalar type and function signature annotations are user declarations. They accompany results and do not override the machine semantics or retype expressions through callers. Structure layouts currently require supplied debug information.
- The bounded semantic pass handles up to 128 blocks and 512 instructions per function. Natural loops and SCCs reflect the available direct-edge graph. Exceptional edges, nonreturning externals, unresolved indirect transfers and incomplete function boundaries affect these results.
- dSYM support reads matching Mach-O line programs and a subset of DWARF declarations. Inline call frames, optimized variable locations, bitfields, complex type graphs, chained fixups, unwind interpretation and general Swift/Objective-C metadata are deferred. A source mapping identifies a file basename, line and column. Source contents are never read.
- Register details follow Capstone with corrections for ARM compare aliases and register-test branches. Stack diagnostics list instructions writing the stack pointer. Full frame-size inference, path-sensitive stack recovery and unwind interpretation remain open.
- The app provides function and item filtering, navigable graphs, a paged whole-file hex view, a diagnostics disclosure and project annotations. Entropy visualization, directory-level app bundle inspection, a dedicated global search-results panel, source-level debugging and an editable request-log viewer for independently launched stdio clients remain open. Progress is indeterminate. A command palette, editable structure layouts, user-configurable keyboard bindings and a full call-graph workspace remain open. File import and resource serialization can still be expensive on large snapshots.
- Binary comparison ranks byte equality, a modeled scalar-CFG digest and symbol names. Identical small helpers can match several candidates. Register allocation, changed block ordering, inlining and optimization can break matches. Side-by-side diff anchors unchanged blocks and aligns intervening sequences. Repeated or reordered code can make alignment ambiguous. Cross-optimization semantic equivalence and whole-call-graph similarity remain open.

## Deployment and verification

- The tested host is Apple Silicon on macOS 27.2.1. The bundle is ad-hoc signed. Other macOS versions, Intel-host packaging, notarization and distribution signing have not been verified. The Apple Silicon app embeds the Node runtime. Building the repo and optional LLDB/dSYM and Unicorn workflows need their respective external tools.
- One registry and one server instance represent one trust domain. All authorized clients of that instance can read its approved snapshots. Annotation permission applies to the server process. The HTTP token is a shared bearer credential. Per-user OAuth, client identity mapping and per-client write grants require a separate authentication service. Use distinct registries for distinct audiences.
- Read workers enforce cancellation and deadlines. Short synchronous writes and resource handlers run on the server thread. Saturation returns a retryable error. The finite malformed-input tests and sanitizer results leave residual risk in untested files and dependencies.
- The live tests cover the official SDK over both transports, a 2025-11-25 handshake and local Codex discovery. ChatGPT workspace authorization, tunnel provisioning, a live tunnel-client session, Keychain persistence after restart and a complete UI regression matrix have not been verified.

## Operation Eclipse

General while/repeat and generic loops, arbitrary nested branch regions, mutable or recursive capture graphs, many JIT opcodes, Luau bytecode and Luau-specific syntax remain incomplete. Unknown calls and metatables limit effect, type and module resolution. Source relations describe lexical observations and candidate call flows. General cross-module fixed-point propagation, confirmed table layouts, full lexical lifetime recovery, and formal Lua equivalence are outstanding. The Lua worker accepts chunks up to 2 MiB and source files up to 512 KiB. Broad real-world decompilation, per-stage performance profiling and matched real-world behavioral verification remain open.
