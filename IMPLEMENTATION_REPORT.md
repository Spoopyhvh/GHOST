# GHOST 5.0 Preview implementation report

The preview extends the verified 3.0 workspace in place and includes the 4.0 execution and proof checkpoint. Baseline and final tests ran on Apple M4 with macOS 27.2.1 and Node 26.13.0. The original 3.0 source is tagged ghost-3.0-audited-input. Report and project IDs remain compatible. [Baseline tests](dist/v45/baseline/checks.txt)

## Delivered and verified

| Capability | Scope | Verification |
|---|---|---|
| GhostEMU | Optional CPU lab with RX text, RW scratch and stack, ARM64 and x86-64 registers, PC breakpoints, memory watchpoints, and snapshot replay | 50 independently assembled arithmetic cases. Checked wraparound, actual register and memory changes, scratch replay and protection against writes to guest code. |
| GhostSYM and GhostProof | Z3 bit-vector expressions, typed comparisons, assumption checks, bounded decision trees and two-project straight-line scalar proofs | Tested exact 64-bit identities, an independently checked counterexample, signed shifts, infeasible assumptions, two search orders and budget termination. Proved compatible ARM64/x86-64 return-value projections for a compiled fixture. |
| GhostIntelligence and GhostFlow | Evidence-based behavior reports, SSA slices, observed address effects and possible control dependencies | Positive fixture coverage and unresolved-effects checks. All five tools verified on both transports. |
| GhostEvidence and GhostInvestigation | Digest-linked observations, separately attributed notes, private-by-default hypotheses, exact revision links and restorable checkpoints | Tested persistent storage, transactional edits, stale revisions, local sharing, record and project revocation, offline mode and five read tools. |
| GhostAtlas | Locally indexed approved snapshots, prefix search, exact byte or modeled scalar fingerprint evidence | Verified matching across two saved objects, refusal to index a private project and live withdrawal from search. |
| GhostLens and Workbench | Filterable native SSA dependency graph, zoom and instruction navigation, tabs for language and research records | Compiled and signed final bundle. Verified the native dependency graph, its input anchors and zoom control, and private fixture save. Desktop automation timed out on the evidence dialog and later language window probe. Those interactions remain unverified. |
| Language expansion | Lua fixed arity and Lua 5.4 array-store refinement, JavaScript lexical evidence and documented Wasm v1 subset | 18 Lua compiler chunks and 12 live listings, four new fixed-arity fixtures, 301-element Lua table, four JavaScript equivalence examples, two LLVM Wasm listing comparisons, truncation, mutation and budget tests. |
| GhostMCP | **80 read-only tools** and the same five opt-in annotation tools | Successful calls to all 80 over stdio and bearer-authenticated HTTP. Verified HTTP 413 limit, legacy handshake and actual Codex tool invocation against an approved fixture. |
| GhostGuard and GhostLab | Reproducible fixture and guard commands, native ASan/UBSan and CycloneDX software inventory | All **1,800 native semantic cases** passed. Native parsers and fixture suites ran under sanitizers. The inherited npm audit reported five affected dependency packages. After updating the pinned versions, npm reported zero known advisories for the resolved Node tree. |

[Release regression](dist/v45/regression.txt) · [Authenticated HTTP](dist/v45/http.txt) · [Guest execution](dist/v45/emulation.txt) · [Guard and sanitizers](dist/v45/guard.txt) · [Final npm audit](dist/v45/npm-audit-final.json) · [SBOM](dist/GHOST-SBOM.cdx.json)

## Performance

Paired testing on the same host found Foundation's locale-sensitive ordering during JSON serialization was a measurable bottleneck. The deterministic writer reduces sorting and output allocations. Snapshot bytes matched the previous serializer on paired fixtures before the release revision bump. Existing cache hits now avoid writing unchanged reports or bytes.

| Workload | 3.0 measured baseline | Optimized candidate |
|---|---:|---:|
| 35-instruction cold CLI, median of 20 | 13.73 ms | 9.81 ms |
| 8,192 ARM64 instructions, median of 5 | 179.36 ms | 145.17 ms |
| 32,768 ARM64 instructions, median of 5 | 672.86 ms | 549.25 ms |
| Repeated save, median of 12 | 63.19 ms | 63.37 ms |

Repeat-save wall time was comparable. The concurrency test measured an operational difference. A cache-hit save completed while another connection held a write transaction. One capped workload run used 76.9 MB before and 69.8 MB after. This is small-fixture and capped-input evidence. [Performance methodology](PERFORMANCE.md) · [Raw measurements](dist/v45/performance/paired.json)

## Release boundaries

The 5.0 label identifies a preview. The original native and Lua workflows remain supported. General guest executable loading, debugger sessions, symbolic memory and arbitrary native path exploration, full memory-aware decompilation, Python and managed bytecode, compiler signature classification, and remote investigation editing remain open. The declarative SDK is preserved. Account-side ChatGPT verification requires authorized tunnel infrastructure. [Master roadmap](MASTER_ROADMAP.md) · [Known limitations](KNOWN_LIMITATIONS.md) · [Migration](MIGRATION.md)

---

# GHOST 3.0 implementation report

GHOST 3.0 extends the existing native macOS, C++ analyzer, CLI, SQLite and MCP components. The independently checked 2.0 source is recoverable from the gh​ost-2.0-baseline tag. The 3.0 application is ad-hoc signed for this Apple Silicon host. Tests ran on macOS 27.2.1, Apple M4, Node 26.13.0 and the installed Apple Clang and Swift toolchains. [Baseline logs](dist/v3-baseline/checks.txt)

| Area | GHOST 2.0 | Verified GHOST 3.0 change |
|---|---|---|
| Languages | Native Mach-O, FAT, PE, ELF and raw | Stock Lua 5.1–5.4 and LuaJIT 2.0–2.1 bytecode decoding, Lua AST, prototypes, lexical bindings, captures, call sites, constants, CFGs, bounded register pseudocode and optional debug-line correlation |
| Lua transformations | No Lua source pipeline | Deterministic primitive folding, safe table and string expressions, proven branch and redundant assignment edits, source spans, structured justification and original/rendered views |
| Native semantics | 32-bit register and local stack projection | Positive-evidence 64-bit scalar lifting with exact constants, mixed-width effects, shifts, signed comparisons and preserved low-word fallback |
| Mach-O metadata | Symbol inventory and attached dSYM | Bounded Itanium demangling, Objective-C name pools, Swift and unwind section observations and chained-fixup headers |
| Local execution analysis | Static IR and SSA | GhostEMU bounded scalar stepping, register and stack-slot deltas, breakpoints and in-memory checkpoint API. GhostSYM width-tagged expressions, path constraints and finite-domain feasibility. |
| Workspace | Native assembly, hex, pseudocode, SSA and comparison | Lua representations and activity/audit export. Existing native workspace and project opening preserved. |
| MCP | 44 reads and 5 optional writes | 62 reads and the same 5 optional writes. Both transports tested with the SDK. Installed Codex discovered all 62 read tools. |
| Privacy and extensibility | Local registry, approvals, loopback, emergency controls | Shared offline access gate, hashed snapshots, bounded request log and versioned local declarative report extensions |

## Verification

- Re-ran native format, instruction, decompiler and corpus tests. The original 504 semantic comparisons passed. The wide pass added 648 ARM64 and 648 x86-64 comparisons against native machine code and independent expected values. The x86-64 tests used Rosetta. ASan and UBSan ran the native suites including the new width and metadata checks. [Regression log](dist/v3/regression.txt) · [Sanitizers](dist/v3/sanitizers.txt)
- Tested 18 bytecode chunks from six actual compiler versions, 12 live opcode listing comparisons, 4,666 truncated prefixes and 600 seeded bytecode mutations. The source suite tested 120 seeded mutations. Fifteen differential runs across five Lua runtime profiles covered closure and dispatch results, 128 generated arithmetic expressions per profile and long-string newline handling. Source maps verified six debug pairs and withheld matches for stripped or conflicting inputs. [Bytecode oracle](dist/v3/lua-compiler-oracle.txt) · [Source oracle](dist/v3/lua-source-oracle.txt)
- GhostEMU traced exact 64-bit wraparound, an ARM64 moved-lane constant, register changes, breakpoints and checkpoint replay. GhostSYM exercised six finite-domain cases across three branch paths and reported a mixed successful and budget-exhausted loop domain. These are bounded scalar results.
- SDK requests returned successful results for all 62 read tools over both stdio and bearer-authenticated loopback HTTP. Migration, pagination, native metadata, Lua, dual-project correlation, concurrent calls, authorization and the original five annotation writes ran in isolated stores. Offline mode rejected already connected requests and prevented new server startup. A byte mismatch in a disposable registry was detected while the original file stayed intact. Runtime Lua permission tests denied outbound TCP. [Stdio and local checks](dist/v3/regression.txt) · [HTTP](dist/v3/http.txt)
- Opened a Lua source fixture in GHOST.app and observed the transformation from two concatenated literals to the folded value with justification. Opened the activity panel and saw its filter and export controls. Opened the Lua 5.4 chunk and observed decoded instructions and file offsets. The final bundle contains the Lua and scalar CLI helpers, and deep strict code-signature validation and Info.plist validation passed. [Build output](dist/v3/build.txt)

## Benchmarks

Times include only the scope listed. These are measurements on one host and do not establish production throughput.

| Workload | GHOST 2.0 baseline | GHOST 3.0 |
|---|---:|---:|
| Native 35-instruction fixture, median of 10 fresh CLI round trips | 14.94 ms | 21.14 ms |
| 32,768 decoded ARM64 instructions, single raw CLI round trip | 0.775 s | 0.805 s |
| Save 8,192 instructions again, median of five repeat commands | 69.03 ms from the 2.0 release | 81.91 ms |
| Lua 5,589-byte source including simplification, 25 warm samples | — | 7.106 ms median |
| Lua 5.4 bytecode, 574 bytes, 25 warm samples | — | 0.259 ms median |
| 100 scalar traces, 25 warm batches | — | 0.383 ms median per batch |
| 64-case finite-domain feasibility, 25 warm batches | — | 0.309 ms median per batch |

The new registry uses a per-project report revision. This keeps audit-only writes from invalidating cached snapshot JSON. The native timings show slower cold CLI and repeat imports in this sample. No optimization claim is made for those paths. [Native timing](dist/v3/native-benchmark.txt) · [Import timing](dist/v3/import-benchmark.json) · [Lua and scalar timing](dist/v3/benchmarks.json)

## Remaining scope

GhostEMU covers modeled scalar IR. The current release has no general ARM64 or x86-64 CPU backend, mapped guest memory or remote mutation sessions. GhostSYM characterizes an explicit finite domain and does not provide unrestricted symbolic exploration or an SMT backend. Lua source reconstruction is partial, and Luau remains unsupported. Floating point, SIMD, general pointers, jump tables and full interprocedural decompilation remain open. The SDK implements report descriptors. The documentation describes other requested extension points as future work. Live ChatGPT connection and tunnel verification await authorized account infrastructure. [Milestone status](ROADMAP.md) · [Limits](KNOWN_LIMITATIONS.md) · [MCP setup](MCP_SETUP.md)

---

# GHOST 2.0 historical implementation report

## Delivered on Apple Silicon

The existing GhostCore, GhostUI, GhostCLI and GhostMCP components were extended in place. Before editing, the original engine tests, sanitizers, SDK tests, authentication tests, legacy initialization, Codex discovery and signature checks ran on the host. A source archive, reference report, original discovery result and baseline timings are retained. [Baseline artifacts](dist/baseline)

| Capability | Initial release (0.1.0) | Delivered in 2.0.0 |
|---|---|---|
| Decompiler | Independent per-block partial lift | Addressed IR and whole-function low-32-bit scalar model, nested if/else, early return, simple while/do-while and explicit label fallback |
| Data flow | Local register map | SSA values and phis, reaching definitions via operands, use/def links, liveness, propagated constants and dead scalar elimination; aligned leaf stack spill recovery on Apple ARM64 and SysV AMD64 |
| CFG evidence | Direct edges and entry reachability | Dominance/postdominance, natural loops, SCCs, unresolved indirect transfer inventory and suppression of object-file targets needing relocation |
| Symbols and types | Format symbol tables and ABI hints | Mach-O UUIDs, local UUID-checked dSYM attachment, source intervals, selected function/parameter/local/structure DIEs, field offsets and scoped manual scalar and signature declarations |
| Comparison | Names and interval bytes | Ranked byte, normalized scalar-CFG and name evidence, with side-by-side assembly and pseudocode comparison in the app and paged MCP results |
| Native app | Assembly, hex, partial pseudocode, clickable CFG | Synchronized full-function pseudocode, IR and SSA views, navigable variable uses and diagnostics, saved-function comparison and transactional annotation undo/redo |
| MCP | 25 default reads, 3 optional writes | 44 default reads, 5 optional writes, including the original 25 reads. New tools carry structured result schemas. Both transports continue to share grants and read-only mode. |
| Project store | One report per content ID | Schema-1 compatibility, in-place upgrade with existing grants and notes, engine-revision-aware repeat import cache and isolated nondefault budgets |
| Limits | Fixed 32,768-instruction ceiling | User-selected traversal budget up to 65,536 and a separate per-function semantic work limit of 128 blocks or 512 instructions |

## Verification on the release

| Check | Observed result |
|---|---|
| Native integer equivalence | 226 ARM64 diamond, signed conditional and loop cases compared the original assembly, compiled reconstruction and independent expectations. Five additional negative cases withheld complete output for invalid frame, flag or return assumptions. [Semantic tests](dist/verification/semantics.txt) |
| Compiler corpus | Built Clang ARM64 and x86-64 at O0/O1/O2, stripped and unstripped, for 12 images. Compiled the reconstructions on the host and compared them with native source and independent arithmetic results for 150 stack-spill and 128 nested-loop/factorial cases. For both ISAs the corpus produced 1, 3 and 1 modeled functions at O0, O1 and O2. Floating-point and opaque functions remained partial. [Corpus results](dist/verification/corpus.txt) |
| Decoder and parser regression | Existing format tests, nm/LLVM objdump/otool checks and custom decoder differential tests passed. Eleven malformed inputs, 60 header mutations and 80 instruction-stream mutations exercised the bounds and fallback paths. Native suites also ran under ASan and UBSan. [Engine](dist/verification/engine.txt) · [Sanitizers](dist/verification/sanitizers.txt) |
| Debug evidence | Imported a matching dSYM, recovered compiler.cpp line mappings and Pair member offsets 0 and 4. The wrong UUID was rejected. The SDK read actual parameters, fields and source lines through the server. [SDK transcript](dist/verification/stdio.txt) |
| Cross-version comparison | A no-op insertion matched by normalized scalar-CFG digest. A moved unmodified routine matched by bytes. A changed constant retained the name match and produced a pseudocode difference. Both SDK transports exercised all three cases. [HTTP transcript](dist/verification/http.txt) |
| Compatibility and permissions | Loaded an archived report from a schema-1 store while a live client remained connected. Reimport kept the default project ID, grant and original annotation. A nondefault budget stayed private. Undo/redo and invalidation of redo after a divergent edit passed. The write suite exercised all five operations, byte integrity, rejected writes, emergency disable and revocation. [Compatibility](dist/verification/compatibility.txt) · [Permissions](dist/verification/permissions.txt) |
| Transport and client | SDK initialization, discovery, the end-to-end analysis workflow, concurrent reads, unauthenticated HTTP rejection and live revocation passed. The installed Codex app-server discovered 44 tools using an isolated configuration. [Stdio](dist/verification/stdio.txt) · [HTTP](dist/verification/http.txt) · [Legacy handshake](dist/verification/legacy.txt) · [Codex](dist/verification/codex.txt) |
| Native workspace | Opened joins-arm64.o in GHOST.app. The workspace reported 23 instructions and 3 functions. The pseudocode view showed both assignments and the join for _choose. Selecting _countsum updated the listing to the loop and the graph to its four blocks. In the final bundle the SSA view displayed w2_phi3 with its two predecessors. Clicking the phi selected the add at 0x10 and showed the incoming jump reference. The final bundle passed deep strict signature verification and Info.plist validation. [Bundle checks](dist/verification/signature.txt) |

## Performance on the same M4

| Operation | Before | After |
|---|---:|---:|
| Cold CLI process, 35-instruction ARM64 fixture, median of 10 | 13.40 ms | 15.37 ms |
| 160,000-byte raw ARM input, 32,768-instruction cap, one CLI round trip | 0.782 s | 0.769 s |
| Repeated save, 8,192 ARM64 instructions, median of 5 after first import | 257.43 ms | 69.03 ms |

The cold fixture includes process startup, parsing and JSON transfer. The raw measurement is a single run. The repeated-save comparison isolates the revision-aware cache introduced during this development cycle. Its before measurement used the semantic engine before the cache change. First import in the final cache benchmark took 277.15 ms. [Baseline CLI](dist/baseline/benchmarks.json) · [Release CLI](dist/benchmarks.json) · [Pre-cache import](dist/baseline/before-cache.json) · [Release import](dist/import-benchmark.json)

## Reproduce and interpret the results

Run `scripts/build.sh`, `scripts/test.sh` and `scripts/sanitize.sh` from the checkout. The HTTP test uses loopback port 49581. `python3 tests/import_benchmark.py` measures a new isolated cache. Run the release benchmark outside the sanitizer or other concurrent builds for comparable timings.

The model covers selected integer effects on observed direct edges. Full-width machine state, general memory SSA, interprocedural type recovery, reconstructed jump tables, general switch/for recovery, optimized variable locations, broad cross-optimization matching, parallel native function scheduling and quantitative progress remain open. Per-user OAuth, a provisioned Secure MCP Tunnel and live ChatGPT discovery require separate deployment or account verification. No account-side test was performed in this cycle. [Coverage and deployment limits](KNOWN_LIMITATIONS.md) · [Connection guide](MCP_SETUP.md)

---

## Historical release 0.1.0

The minimum acceptance path runs on this Mac. GHOST opens a compiled Mach-O executable, parses it with its own engine, disassembles it with Capstone, discovers function starts and presents a CFG. The same snapshot is navigable through a headless MCP server with explicit local project approval.

The implementation is in Sources/GhostCore, Sources/GhostCLI, Sources/GhostUI and server. SwiftPM builds the UI. CMake builds the engine and CLI. The build places the signed app bundle, CLI, server launcher, schema exports and client configuration under dist. The server runs independently of the app.

## Host and build

| Component | Observed environment |
|---|---|
| Hardware | Apple M4, 10 CPU cores, 16 GB memory |
| Operating system | macOS 27.2.1, ARM64 |
| Available disk at inspection | 339 GiB |
| Compiler | Apple Clang 21.0.0 and Swift 6.4.2 |
| Build tools | SwiftPM and project-local CMake 3.31.6 |
| Reference decoder | Capstone 5.0.6 |
| MCP implementation | Official TypeScript SDK 2.0.0, Node 26.13.0 |
| Codex verification client | codex-cli 0.172.0 app-server |

## Historical acceptance evidence

| Check | Observed result |
|---|---|
| Native file opening | Opened fixtures/branches-arm64 through the app's file picker. The workspace reported 35 instructions and four discovered functions, including a linker stub. |
| Address navigation and graph | Navigated to _tally at 0x100000460. The app showed five blocks, five edges and a direct incoming call at 0x1000004cc. Addresses are specific to the tested fixture build. |
| Independent oracle | The engine test compares ARM64 instruction mnemonics at each fixture address with llvm-objdump, verifies symbol addresses against nm and checks the otool listing. |
| Other inputs | Both universal slices, both PE widths including a test import, an ELF64 C++ object and raw code passed the fixture checks. |
| CFG and decoder | Branch and fallthrough destinations were checked against terminal instructions. Recursive traversal skipped an unreachable byte sequence. The independent x86 subset agreed with Capstone on the five supported encodings. |
| Partial lift | Constant return and overwritten assignment checks passed. The MCP client recovered the fixture's return value of 42. |
| Malformed inputs | Eleven truncated or malformed inputs produced controlled errors. Sixty seeded mutations returned either a result or a controlled parser error. The engine suite also passed with AddressSanitizer and UndefinedBehaviorSanitizer on Ghost's native sources. |
| MCP protocol | The official SDK client discovered and invoked all 25 read tools over stdio and authenticated Streamable HTTP. It checked a project → function → assembly → CFG → bytes workflow, concurrent requests, invalid arguments, project rejection, a resource read and revocation. |
| Write authorization | All three optional tools changed only the project database. Original fixture bytes matched before and after. Private saves, explicit grants, live disable and revoked resource access were tested. |
| Untrusted metadata | A fixture literal containing an instruction-like phrase round-tripped as a string value. Tool inventory and grants remained under server control. |
| Client compatibility | An explicit 2025-11-25 session negotiated capabilities. The installed Codex app-server discovered 25 tools in an isolated configuration. |
| Packaging | The release build completed. The app passed deep strict code-signature verification and its Info.plist passed plutil validation. |

## Historical performance

The benchmark includes CLI process startup, analysis, serialization, transfer and Python JSON decoding. Ten fresh CLI invocations on the 33,504-byte ARM64 fixture had a median round trip of **15.68 ms**. A 160,000-byte raw ARM fixture reached the 32,768-instruction ceiling and returned in **0.836 s**. These are measurements on the host above. The script refreshes the machine-readable results on each ordinary engine test run. [Rechecked baseline benchmark](dist/baseline/benchmarks.json)

## Reproduction

Run scripts/build.sh and scripts/test.sh from this checkout. The HTTP test briefly uses authenticated loopback on port 49581. Run scripts/sanitize.sh for the instrumented native suite. The protocol and Codex tests use temporary project stores and an isolated client configuration. The SDK tests regenerate the tool-schema files.

## Delivery boundary

ChatGPT and Secure MCP Tunnel setup are documented, with account-side verification outstanding. The desktop check exercised the real app during development. The final release subsequently passed compilation and bundle verification. An end-to-end account connection requires the user's workspace permissions, tunnel ID and runtime credential. [Setup guide](MCP_SETUP.md)

Advanced binary formats, decompiler coverage and multi-client authorization remain limited. [Detailed limitations](KNOWN_LIMITATIONS.md)
