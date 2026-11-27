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
