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
