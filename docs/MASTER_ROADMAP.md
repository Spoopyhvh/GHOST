# Operation Ascension engineering tracker

The development checkpoint `ghost-9.0-development-base` points to the audited 8.1 release at `53e327c`. Historical reports are preserved below. Launch and network checks use disposable fixtures and registries.

| Checkpoint | Acceptance measure | Verified result and open work |
|---|---|---|
| 8.2 Native decompiler | Re-execute the unchanged 30 builds and rank every partial result. Compile new held-out reconstructions against native and independent references. | 20 of 30 modeled, all 1,280 comparisons matched. Separate C holdout 11 of 42. External aliases, repeated calls and SIMD remain partial. |
| 8.3 Lua | Preserve signed-zero and dialect guards and compare six independent reference tools. | All 12 instruction listings matched. Fully modeled prototype listings increased from 50 to 66 of 72 debug prototypes. Dynamic cleanup, full loop reconstruction and runnable source recovery remain incomplete. |
| 8.4 Execution and proof | Verify isolated capture-based calls, runtime replay, proof provenance and native arithmetic on both ISAs. | 144 new Unicorn comparisons and 2,662 scalar comparisons. Both ISAs replayed a distinct native byte-proof witness. Only restricted leaf invocation and straight-line native proof are covered. |
| 8.5 MCP | Preserve default 88/5 schemas and verify isolated stdio and authenticated HTTP with actual Codex. Default-deny ambiguous approvals. | Passed local compatibility, verification, migration and opt-in compound reads. Live ChatGPT requires workspace authorization and a private tunnel. |
| 9.0 Workstation | Exercise actual desktop changes, preserve records and archive a matching fresh build with checked hashes. | Coverage, Lua, legacy grants and local backup verified in the signed desktop build. Broader windows and live debugger UI remain open. Checkpoints and documentation are in the release archive. |

[Detailed results](IMPLEMENTATION_REPORT.md) · [Release gates](RELEASE_READINESS.md)

# Operation Integrity checkpoint

| Workstream | Dependency | Acceptance and current record |
|---|---|---|
| Preservation and baseline | Clean 8.0 tag | Detached rebuild, reproducible fixtures, hashes and original suite recorded in dist/v81/baseline. |
| Proof, parser and semantic remediation | Independent failure before repair | Preserve original code and expectations, add counterexamples, reject inconsistent evidence, validate against independent CPU, compiler and language oracles. See AUDIT_TRACKER.md and SEMANTIC_CORRECTNESS_REPORT.md. |
| Authorization, privacy and storage | Disposable 7.0/8.0 copies and transport clients | Validate negative access, late withdrawal, atomic edits, interrupted writes, backup restore and offline behavior. See STORAGE_AUDIT.md and SECURITY_AUDIT.md. |
| Application and distribution | Matched native/helper build | Validate actual signed desktop views, Unicode relocation, relative launchers and sorted payload hashes. See DESKTOP_AUDIT.md and PACKAGING_VERIFICATION.md. |
| Operational release gates | Independent user, hardware or account access | Historical grant review, production signing, older hardware/OS testing and account-side ChatGPT call remain open. See RELEASE_READINESS.md. |

# GHOST 8.0 engineering roadmap

The input was independently audited at **ghost-7.0-audited-input**. GHOST 8.0 is an engineering preview. Each result below records the scope that ran and what still prevents the full acceptance target. [Implementation report](IMPLEMENTATION_REPORT.md)

| Requirement | Acceptance evidence | Remaining engineering or environmental blocker |
|---|---|---|
| Independent baseline | Rebuilt 7.0 from its tag and ran the two transports, 1,800 native comparisons, 50 Unicorn fixtures and Guard. The same stored IDs, grants and annotation survived migration. | Full older macOS and multi-host matrix. |
| Guest loading | Mapped real freestanding ARM64 and x86-64 Mach-O images from one pinned fixture across four compiler builds. Checked ABI setup, W^X, guard pages, traces, stepping, watchpoints and replay in 64 scenarios. | General project intake, validated relocations, controlled dependency models and guest OS services. Local fixture admission is intentionally narrow. |
| Symbolic native memory | Existing SSA now models four- and eight-byte aligned local frame objects. Cross-ISA return proof consumes slot definitions and identifies actual load/store instructions. Independent compiler confirmed the counterexample. | Current SSA has disjoint slot variables rather than aliasable byte arrays. It does not lift general pointer, external, heap or global memory. |
| Decompiler | 256 compiled comparisons in the targeted suite and 162 successful held-out x86-64 executions. Width mismatch, overlap and uninitialized state remain partial. | ARM64 shift-decorated operands, byte or mixed-width alias modeling, FP/SIMD, indirect control, external memory and interprocedural modeling. |
| Lua | 72 supported assertions, 12 partial, one unsupported, zero incorrect on 12 new compiled fixtures and 12 runtime oracles across six compilers. | Ambiguous joins, close actions, open table append and dynamic dispatch, plus Luau. |
| Debugging | Explicitly launched self-authored fixture with Apple LLDB. Breakpoint resolved to its source line. | macOS debugserver failed to pause the process. Live stepping, watchpoints and crash session workflows unverified. |
| Portable bundle | Relocated signed app, no Node on PATH, poisoned preload environment, tool calls, deployed minimum and startup checks. | Apple Silicon macOS 27.2.1 verified. macOS 14 running host and distribution notarization unavailable. Optional Unicorn and developer tools remain external. |
| Independent benchmarks | Four held-out compiler objects compared against LLVM symbols and disassembly and against compiled source. Report includes precision/recall, coverage, peak RSS and time. | Independent external matching corpus, broad and large binaries, and multi-host measurements. |
| Security | Sanitizers, malformed-input and mutation suites, offline worker test, isolated fixture checks, request bounds, grant rechecks and atomic annotation permissions. | Coverage-guided continuous fuzzing, a hard aggregate memory cap, and tamper-evident local audits. |
| Native workspace | Signed desktop copy verified an eight-byte load navigating to its reaching store and the Lua 5.4 bytecode view opening directly to decoded instructions. | Production guest, arbitrary memory and debugger workspaces depend on stable engines. |
| MCP maturity | No additional tools. Existing function proof and memory dependency tools now report native slot data. Both transports, exact schemas, project gates and real Codex call verified. | General guest sessions and memory proofs beyond the stated subset have no MCP exposure. |
| ChatGPT | Local SDK, Codex and authenticated Streamable HTTP verified. Official requirements and on-host absence of tunnel client and selected credentials checked. | Provision an authorized tunnel and complete private account/workspace plugin discovery. |
| Release acceptance | Signed bundle, separate source and Git archives, checksums and reproducible verification logs. | Production readiness requires the unresolved execution, debugging, memory and distribution work above. |

## Historical 6.0 and 7.0 checkpoints

The 5.0 Preview input is tagged **ghost-5.0-audited-input**. The 6.0 analysis checkpoint and 7.0 Preview are recoverable through **ghost-6.0-analysis-checkpoint** and **ghost-7.0.0-preview**. The test host was Apple M4 with macOS 27.2.1. See the [implementation report](IMPLEMENTATION_REPORT.md) and machine-readable release logs under dist/v67.

| # | Milestone | Depends on | Acceptance and observed status | Remaining work |
|---|---|---|---|---|
| 1 | Independent baseline | 5.0 source and toolchain | Rebuilt original source and verified 1,800 scalar comparisons, 80 read tools, five annotations and 50 Unicorn fixtures. Reproduced and repaired the native Evidence timeout. | Repeat extended desktop workflows on a second macOS version. |
| 2 | GhostVM | 1 | Static image planning and address translation verified on real FAT slices and controlled ELF layout cases, including page conflicts, file bounds and W^X. | General guest execution, relocations, virtual environment, heap and guest snapshots. Unicorn execution remains available for lab fixtures. |
| 3 | GhostSYM | 1 | Z3 finite arrays, symbolic indices, read-over-write, conditional updates, bounds and alias classifications tested. | Native-memory lifting, state merging across native paths, interprocedural summaries. |
| 4 | GhostProof | 3 | Memory effects compared under explicit alias assumptions, with exact counterexamples replayed independently. CLI, MCP and compiled native inspector. | Native memory equivalence, loop invariants, and proof-to-assembly navigation for general inputs. |
| 5 | Native decompiler | 1 | Existing SSA and scalar semantic corpus verified. Unsupported operations remain visible. | General Memory SSA, object and type conflict recovery, FP/SIMD, indirect targets and exception reconstruction. |
| 6 | GhostLua | 1 | Fixed-argument tail calls forward all return values in Lua 5.1–5.4. Verified with four compiler/runtime oracles and existing chunk regressions. | Broad multireturn and coroutine reconstruction, metatable semantics and Luau. |
| 7 | GhostTrace | 2 | Deferred. | Authorized launch/attach workflow and debugger workspace with independently tested permissions. |
| 8 | GhostUniversal | 1 | CPython 3.9/3.11 and JVM class versions 52.0/61.0 statically decoded and checked against independent tooling. CLI, project grants, MCP and instruction UI wired. | Python other versions, JAR, .NET, DEX, full Wasm validation and JavaScript control-flow lifting. |
| 9 | Other processor architectures | 1 | A32 and Thumb raw modes plus RV32 and RV64 raw, RV64 ELF64, with tested direct branches. | ABI and semantic lifts, additional containers, MIPS and PowerPC. |
| 10 | GhostKnowledge | 1 | Indexed direct calls, references, containment, symbols and known literals, with bounded traversal, report-revision binding and live ACL. | Larger relation vocabulary, inference over stored types and cross-project graph visualization. |
| 11 | GhostAtlas | 10 | Approved-index literal search and existing function fingerprints covered by tests and scoped benchmark. | Compiler/library corpus, similarity precision and recall, cross-optimization and cross-architecture matching quality. |
| 12 | GhostScript | 1 | Local explicit JSON pipelines with typed projections, filters, sorting and counts tested on actual ARM64 analysis. v1 reports preserved. | Additional declared analysis operations and isolated executable extensions. |
| 13 | GhostBridge | 1 | Versioned same-snapshot annotation interchange with local preview and transactional apply. | External tool adapters and interchange for structures, CFGs and evidence. |
| 14 | GhostLab | 1–9 | Fixed-catalog regression runner emitted JSON results with measured durations, test paths and transcript digests. | Multi-compiler matrix orchestration and richer expected/actual semantic outcome capture. |
| 15 | Feedback loop | 14 | Nonzero test exits produce bounded machine-readable diagnostics linked to suite and fixture paths. | Automatic reduction and persistent catalog of confirmed discrepancies. |
| 16 | Native workspace | 1, 4, 8 | Separate Research Records window tested through capture and persisted history; proof inspector showed its verified result in the native UI, and packaged language views compiled. | Docking, advanced type and VM panes, rich job management and more desktop automation. |
| 17 | MCP | 2–4, 8, 10 | 88 read tools plus the original five optional annotations. SDK transport tests cover new tools, bounds and live ACLs. | Remote investigation writes, authenticated collaborators and generalized batch workflows. |
| 18 | ChatGPT | 17 | Verified local Codex and authenticated HTTP protocol path. Setup documented from official requirements. | Account operator must provision an authorized private tunnel and complete plugin creation and live verification. |
| 19 | Privacy and isolation | 1, 2, 10–13 | Negative grants, revocation, no network for static workers, source hashes, private indexing denial and annotation conflicts tested. | Encrypted storage, retention policies and broader per-client ACLs. |
| 20 | Performance | 1, 10 | Paired native CLI/save workload and indexed versus scan query measurements recorded. | Large executable and RSS profiling, incremental analysis and native launch profiling. |
| 21 | Release verification | All delivered work | Reproducible build and suites for scalar semantics, malformed inputs, sanitizers, transports, migration, desktop evidence and signed package smoke. | Longer fuzz campaigns, complete desktop coverage and notarization. |

## Historical 4.0 and 5.0 audit

The previous roadmap below records each of the 32 original milestones and its outstanding scope at the 5.0 checkpoint. The current table above supersedes its status claims for this release.

The verified GHOST 3.0 checkpoint is tagged **ghost-3.0-audited-input**. New work preserves the snapshot format and existing MCP approvals. GHOST 4.0 tracks execution and formal-analysis foundations. GHOST 5.0 tracks evidence-centered analysis on those foundations. Status reflects observed implementation and validation.

| # | Milestone | Depends on | Acceptance criterion | Status |
|---|---|---|---|---|
| 1 | Independent baseline | 3.0 checkout | Rebuild; run baseline tests and both MCP transports; capture Git checkpoint and timings | Passed rebuild, original suites, 62-tool SDK checks on both transports and recoverable Git tag. |
| 2 | GhostEMU | 1 | Execute known-safe ARM64 and x86-64 fixtures with protected memory, state changes, resource bounds and deterministic replay | Experimental closed-fixture Unicorn lab. 50 two-ISA comparisons plus JIT, W^X, replay and access checks passed. General loader and guest environment remain open. |
| 3 | GhostSYM | 1 | Solve bit-vector path feasibility, prune a contradictory branch and disclose budget exhaustion | Experimental Z3 decision-tree solver. Pruning, exploration orders, budgets, unknowns and exact witnesses tested. Arbitrary native paths and symbolic memory remain open. |
| 4 | GhostProof | 3 | Prove a full-width identity and independently check a counterexample to a false identity | Delivered scalar expressions and compatible straight-line SSA returns. Verified arithmetic, counterexamples and approved cross-ISA comparison. General control flow remains open. |
| 5 | Native decompiler | 1 | Compare recovered results against native reference code and preserve unresolved instruction diagnostics | Preserved original scalar semantics, 1,800 native cases passed. Full memory IR, FP, SIMD and indirect recovery remain open. |
| 6 | Lua | 1 | Test stock chunk versions and source transforms against independent runtimes; preserve input | Improved fixed call/return/vararg slots and Lua 5.4 table writes. Six-compiler differential and new arity tests passed. Open counts, complex metatables and Luau remain open. |
| 7 | GhostTrace | 1 | Explicitly approved local fixture, source breakpoints and stack records | Open. Live debugger launch requires an explicit fixture authorization and a separate workspace. |
| 8 | GhostIntelligence | 1 | Return proven or observed behavior, evidence addresses and assumptions | Delivered evidence-based behavior and observed effects, all five shared tools verified with SDK. |
| 9 | GhostFlow | 8 | Verify backward and forward dependence sets on controlled phi/loop fixtures | Delivered SSA slices, possible control influence and promoted-memory evidence. Interprocedural and general alias tracking open. |
| 10 | GhostEvidence | 1 | Durable IDs, provenance, confidence and revision-safe storage | Delivered hash-linked observations, local snapshots and attribution. Private-by-default sharing and stale revision tests passed. |
| 11 | GhostInvestigation | 10 | Resume persisted hypotheses and distinguish analyst claims from engine facts | Delivered durable hypotheses, cases, evidence links and checkpoints. Local edits and explicit sharing, with MCP reads. |
| 12 | GhostAtlas | 10 | Search authorized fingerprints/symbols and exclude private projects | Delivered exact and modeled function fingerprint indexing, prefix queries and live filtering. Library similarity and compiler fingerprinting open. |
| 13 | Compiler and library recognition | 12 | Verify observed compiler-family and library evidence on known builds | Open. Existing dependency and runtime section observations remain available. |
| 14 | GhostLens | 8–11 | Display navigable bounded dependence and evidence graphs | Delivered native bounded SSA dependency viewer with filtering, zoom and instruction navigation. Other graph classes open. |
| 15 | GhostPython | 1 | Verify exact offline .pyc format coverage with native tools | Open. |
| 16 | GhostWASM | 1 | Validate bounded binary sections and disassemble supported functions | Delivered experimental version-1 static sections, disassembly and CFGs. LLVM comparison, mutation and limits passed. Full validation and decompilation open. |
| 17 | GhostJavaScript | 1 | Parse source offline using maintained grammar; verify bindings and spans | Delivered experimental Acorn source analysis, lexical observations and source edits. Semantic and mutation checks passed. General scopes and CFG open. |
| 18 | Managed bytecode | 1 | Validate and decode a named supported bytecode format | Open. |
| 19 | MCP compatibility | 1 | Existing reads/writes, grants, audits and offline mode pass both transports | Passed original 62 read tools, five annotation tools, legacy negotiation, imports, authorization, offline and HTTP/stdio tests. |
| 20 | New MCP tools | 3–4, 8–13, 15–18 as available | Schema-backed real data with appropriate ACLs and bounds | Delivered 80 reads and original optional writes. All 80 invoked on both transports, no runtime session or external annotation write tools. |
| 21 | Agent workflows | 8–11, 20 | Paginated compound evidence package with direct raw references | Delivered a paged function behavior package with separate raw dependency and evidence tools. General multi-function batching open. |
| 22 | Collaboration | 10–11 | Attributed concurrent writes, isolation and conflict detection | Delivered transaction-safe local revisions, stale-edit tests, attribution and reviewed sharing. Client identities and remote writes open. |
| 23 | ChatGPT connection | 19–20 | Authenticated SDK end to end and account-side connection if authorized | Codex made a real tool call. Authenticated HTTP and tool discovery passed. Authorized ChatGPT tunnel infrastructure unavailable in this run. |
| 24 | Native workspace | 8–11 | Browse persisted evidence and synchronize with program locations | Delivered dependency, evidence, investigation, JavaScript and Wasm views. Dependency and private save smoke passed. UI automation timed out during evidence interaction. Broad workspace controls open. |
| 25 | GhostScript | 1 | Versioned, bounded and explicitly loaded extension runtime | Preserved declarative report SDK. Executable extensions deferred. |
| 26 | GhostBridge | 10 | Documented round trip preserves addresses and provenance | Open. Existing report exports preserved. |
| 27 | Private workspace | 10–12, 19 | Offline denies access, private records and binaries stay excluded | Preserved offline denial, hashes and audit; added record privacy and Atlas exclusions. Encrypted storage and retention controls open. |
| 28 | GhostGuard | 1, new parsers | Sanitizers, defensive mutation tests, SBOM and offline verification | Delivered Guard script, SBOM, controlled mutation tests and patched dependency pins. npm audit reported zero known Node advisories. Continuous fuzz coverage open. |
| 29 | Performance regressions | 1 | Profile cold CLI/repeat imports and measure before and after | Cold median 13.73 to 9.81 ms; capped 32,768 instructions 672.86 to 549.25 ms. Repeat save comparable, with redundant writes eliminated. |
| 30 | Large-project scaling | 29 | Measure increasingly large inputs with bounded memory and outputs | Measured small and capped raw workloads. Full incremental engine, scheduling and larger project support remain open. |
| 31 | GhostLab | 2–6, 15–18 as available | Reproduce native, Lua, symbolic and guest fixtures against independent ground truth | Delivered reproducible Lab script for native, solver, Lua, JavaScript and Wasm fixture comparisons. Fixture-only Unicorn tests run via explicit option. |
| 32 | Independent validation | All delivered features | Fresh builds, tests, regressions, transport and desktop smoke checks | Release, sanitizer, SDK, Codex, migration and parser tests passed. Partial native desktop smoke. Coverage outside the documented models remains open. |

Baseline host is Apple M4 on macOS 27.2.1, with Node 26.13.0. The baseline test run is recorded in dist/v45/baseline/checks.txt. Re-run performance measurements on the same fixture before attributing changes to the release.

### Historical checkpoints

The 3.0 input is tagged ghost-3.0-audited-input. Independent implementation checkpoints cover dependencies and behavior (937196c), project cache (3dcb510), native serialization (15a465b), evidence (923e3c5), Wasm (34d77b9), Lua fidelity (29c28e1) and the native dependency graph (343512e). The 4.0 engine checkpoint and 5.0 preview are retained in the release Git bundle. [Implementation report](IMPLEMENTATION_REPORT.md)
