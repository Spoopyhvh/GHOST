# Operation Titan release decision

**Engineering Preview development checkpoint. The 10.0 release gate remains open.** Reconstruction improved from 11 to 19 of 42 established C variants. The separate zlib scalar subset improved from 3 to 6 of 18, below the 80% target. All 50 unmatched semantic reconstructions on the full zlib workload are reported as partial. Comparable LLVM instruction starts and text symbol agreement are measured separately.

The macOS application uses an ad hoc signature. Developer ID signing and notarization have not been performed. The package script builds the application, checks its signature and relocated runtime, tests targeted evidence against the bundle, records the source commit, packages its Git ancestry and generates SHA-256 checksums. It creates a development archive without applying a final release tag.

Current acceptance blockers include general memory effects and alias proofs, a complete structured typed IR, broader structure and signature inference, jump-table recovery and stripped-image evaluation without function-start metadata, full transactional type editing, evidence of interprocedural convergence, and performance parity. Future milestone tags remain contingent on their documented gates.

[Verified reconstruction](DECOMPILER_COVERAGE_REPORT.md) · [Real-world evaluation](REAL_WORLD_BENCHMARKS.md) · [Performance](PERFORMANCE_REPORT.md) · [Known limitations](KNOWN_LIMITATIONS.md) · [Milestone gates](TITAN_ROADMAP.md)

# Operation Integrity II release gate (9.1)

**Decision: GHOST 9.1 remains an Engineering Preview for local research on Apple Silicon. It is not production-ready and not distribution-ready.**

The audit found one critical defect (CA-01, a false equivalence certificate) and two high-severity availability defects in the proof runtime (CA-02, CA-08). All three are repaired with failing-first regressions and independent campaigns. The release is materially safer than 9.0, but a critical soundness defect of a previously fixed class (GI-02) recurring through a new path means the proof subsystem should not be treated as certified beyond its tested scope.

| Gate | Status | Evidence |
|---|---|---|
| Existing project compatibility | Pass | Full suite; 8.1 store upgrade test; 9.0 reports readable (proofs require a re-save). |
| Existing MCP schemas | Pass | No schema changes; 88 + 5 tools. |
| Proof provenance | Pass | Re-lift gate retested with forgeries. |
| Proof soundness | Pass within scope | 0 false certificates in 5,640 pairs after CA-01. |
| Legacy grant protection | Pass | Real 8.1 store, default deny. |
| Independent evidence sharing | Pass | Private evidence hidden on approved projects. |
| Original file integrity | Pass | Existing `verify_project_integrity` and bridge tests; tamper test. |
| Offline privacy | Pass | Kernel network denial. |
| Guest isolation | Pass within scope | Restricted leaf emulation only. |
| Reproducible packaging | Pass on one host | 2,075 identical manifest entries. |
| Distribution signing / notarization | **Not met** | Ad hoc signature; Gatekeeper rejects. |
| Desktop coverage | **Partial** | Launch, load, navigation, assembly and inspector verified with window captures; one layout defect fixed (CA-09). Pseudocode/SSA/CFG/Lua/Memory Proof/Evidence/Backup/Grant review/Privacy/MCP panes were not driven interactively: this session lacked macOS Accessibility permission. |
| Live ChatGPT | **Not met** | Requires the user's workspace and Platform authorization. |
| Platforms | **Not met** | One Apple M4, macOS 27.2.1. |

## Remaining user actions

1. **Desktop pass:** grant Accessibility permission to the terminal used for testing (System Settings → Privacy & Security → Accessibility) or run a computer-use session, then drive the remaining panes against a disposable store.
2. **Distribution:** sign with a Developer ID Application certificate, enable the hardened runtime, notarize and staple; re-run `spctl --assess`.
3. **ChatGPT (current OpenAI documentation, rechecked 2026-11-27):** get permission from the ChatGPT workspace admin to add and use custom MCP servers; get Platform **Tunnels Read + Manage** (create) and **Tunnels Read + Use** (run/select) from an organization owner or RBAC admin, with the tunnel associated to that workspace; install `tunnel-client` from Platform tunnel settings or its GitHub releases; set `CONTROL_PLANE_API_KEY`; run `tunnel-client init --sample sample_mcp_stdio_local --profile ghost --tunnel-id … --mcp-command "/path/to/GHOST.app/Contents/Resources/GhostMCP"`, then `doctor --profile ghost --explain` and `run --profile ghost`; in ChatGPT go to **Plugins → + → Add custom MCP server → Connection: Tunnel**, create and install the plugin; approve only a fixture project and verify the call in GHOST's request audit. Only outbound HTTPS to `api.openai.com:443` is needed; the Mac is never exposed.
4. **Before relying on proofs from 9.0 projects:** re-save them (engine revision 9.1.0).

```sh
scripts/build.sh
scripts/sanitize.sh   # ASan+UBSan GhostCLI; the gate skips native fuzzing if it is stale
GHOST_LUA_COMPILERS=/path/to/lua-trees GHOST_TEST_EMULATION_LAB=1 \
  GHOST_BASELINE_ROOT=/path/to/built-8.1 GHOST_AUDIT_FUZZ_SECONDS=120 scripts/test.sh
```

The gate always runs `tests/fuzz_readers.mjs`, which mutates every language reader in process and replays `fixtures/fuzz/`, and runs native fuzzing under sanitizers for `GHOST_AUDIT_FUZZ_SECONDS` (default 60). Raise `GHOST_FUZZ_ITERATIONS` (default 20000) for a deeper language pass. Add each fixed finding's reproducer to `fixtures/fuzz/<reader>/`.

# Operation Ascension release gate

**Engineering Preview on Apple Silicon.** The candidate met the 20-of-30 native coverage target with zero mismatches on the modeled test inputs. The independent C corpus, Lua compiler listings, native byte proof, optional guest leaves, local LLDB run, default-deny migration, both MCP transports and packaged Codex calls provide separate verification. Broader program semantics, deployment platforms, developer distribution credentials and live ChatGPT access remain pending.

| Release gate | Evidence |
|---|---|
| Original 8.1 identity and checks | Detached same-source build, matched release checksums and original regression and transport logs under dist/v90/baseline. |
| Semantic coverage | Unchanged 30-build runner, additional 42 compiled variants, targeted ARM64/x86-64 assembly, SSA/CFG and scalar runtime regressions. |
| Security and privacy | Stored-evidence rejection, legacy grants paused until confirmed, opt-in research sharing, interrupted-save recovery, authenticated transport tests and immutable original fixtures. |
| Native memory and guest execution | Local byte SSA and Z3 cross-ISA witness replay through native code. Unicorn verified typed standalone leaves and prior fixtures. User-facing documentation names the isolated scope. |
| Desktop workflows | Actual packaged-app interactions with owned test files and a disposable migration registry. See screenshots and remaining UI coverage. |
| Packaging | Portable Unicode path, minimal environment, fixture proof and SDK results, same-host clean rebuild and extracted-payload signature checks. |

```sh
scripts/build.sh
scripts/test.sh
scripts/guard.sh
scripts/audit-threads.sh
python3 tests/audit_offline.py
python3 tests/ascension_holdout_c.py
.deps/bin/python -I tests/guest_leaf_execution.py
python3 -I Sources/GhostTrace/fixture.py --launch-fixture
scripts/package-integrity.sh ascension
```

Use logged-in macOS accessibility access for the desktop workflow. The optional Unicorn and LLDB checks require ordinary local JIT and debugger permission for the owned fixtures. HTTP tests use temporary authenticated loopback ports. Set GHOST_LUA_COMPILERS for the six reference compilers and interpreters. Report results, unsupported cases and host assumptions separately. [Audit tracker](MASTER_ROADMAP.md) · [Packaging](PACKAGING_VERIFICATION.md) · [Native coverage](DECOMPILER_COVERAGE_REPORT.md) · [Desktop](DESKTOP_ASCENSION.md)

# Operation Integrity release gate

**Retain Engineering Preview for local research on Apple Silicon.** The repaired candidate meets the scoped baseline regression, preservation, reproducible same-host payload and authenticated local MCP requirements. It does not meet the evidentiary threshold for a general production or externally distributed release.

| Gate | Evidence | Decision |
|---|---|---|
| Recovery and migration | Tagged clean input, source hashes, detached build, restored 8.0 online backup and separate 7.0 upgrade. IDs, approvals and historical evidence retained. | Passed on disposable test workspaces. Review previously migrated implicit approvals before network use. |
| Semantic correctness | Independent native machine and C oracles, LLVM graphs, six Lua runtimes, held-out solver and language defects repaired. | Passed within the explicitly modeled families. Most independently compiled native function builds remain partial. |
| Confidentiality and durable edits | Private project/record gates, both transports, withdrawal at delivery, atomic audit failure rollback, offline under OS network denial, preserved originals. | Scoped gates passed. Local system account, registry, dependency code and authorized recipient remain trusted. |
| Guest and proof | Corrected fault replay, snapshot ownership and x64 stack alignment. Real Z3 unknown was inconclusive. A previously false certificate was rejected. | Passed on owned restricted fixtures and modeled domains. Arbitrary OS guest execution and native aliased symbolic memory remain outside the release. |
| MCP compatibility | 88 plus five schemas matched the old SDK listing. All methods were invoked successfully on stdio and HTTP. Actual Codex analysis call completed. | Local compatibility passed. ChatGPT requires a workspace-authorized private tunnel and an actual call. |
| App and packaging | Relocated signed app, CLI, SDK and proofs, strict signature checks and byte-identical bundle manifest from a fresh build. Actual desktop navigation and retained images. | Passed on one M4. Limited GUI coverage, unsigned distribution identity, missing notarization and other macOS versions prevent a wider claim. |
| Memory safety and sustained load | ASan/UBSan, bounded fixed-seed parser campaigns, TSan on concurrent C ABI calls and interrupted SQLite writes. | No uncontrolled failure in those final runs. Long-duration fuzzing, resource saturation and broader platform concurrency are unverified. |

Two critical baseline defects received targeted fixes and regression tests. The audit found no remaining critical defect with an established immediate repair in the examined paths. This finite investigation supplies no upper bound on undiscovered defects. Old grant provenance, signing credentials, a live ChatGPT association, representative third-party corpora and broader deployment hardware require separate follow-through.

## Verification on a development Mac

```sh
scripts/build.sh
scripts/test.sh
scripts/guard.sh
scripts/audit-threads.sh
python3 tests/audit_offline.py
python3 tests/heldout_quality.py
node tests/audit_store_upgrade.mjs /path/to/built-8.0
.deps/bin/python -I tests/emulation_lab.py
.deps/bin/python -I tests/emulation_image.py
.deps/bin/python -I tests/audit_guest.py
python3 -I Sources/GhostTrace/fixture.py --launch-fixture
```

The HTTP tests need an available loopback port. The live LLDB and optional Unicorn runs need ordinary system debugger/JIT permissions. The network-denial test creates a sandbox profile. Tests involving signed windows require a logged-in user. GHOST_LUA_COMPILERS can point to the matching reference compiler tree. Test counts distinguish missing optional oracles from real runtime comparisons. The full audit used them in separate recorded runs. For complete reproduction and reported exceptions consult [packaging](PACKAGING_VERIFICATION.md), [desktop](DESKTOP_AUDIT.md), [MCP](MCP_VERIFICATION_REPORT.md), [performance](PERFORMANCE_REPORT.md) and [security](SECURITY_AUDIT.md).

## Operation Eclipse • Engineering Preview

The supported owned subset met its preregistered target in debug and stripped builds on six compilers. Real-world coverage remains limited, particularly for mutable closures and branching. Distribution is a locally ad hoc signed Apple Silicon preview. See [the baseline](ECLIPSE_BASELINE.md), [real-world results](LUA_REAL_WORLD_BENCHMARKS.md), [MCP measurements](MCP_EFFICIENCY_REPORT.md) and [security evidence](LUA_SECURITY_VERIFICATION.md). The results support bounded reconstruction and inspection, with no general Lua equivalence or professional-grade coverage claim.
