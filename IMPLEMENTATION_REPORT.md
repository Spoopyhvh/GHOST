# GHOST 2.0 implementation report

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
