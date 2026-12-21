# Operation Integrity II security verification (9.1)

Independent audit by Claude. All destructive checks used disposable stores and owned fixtures.

| Area | Method | Result |
|---|---|---|
| Proof soundness (security-critical) | MCP reproduction, generated pair campaign with native confirmation, stored-evidence forgery | **CA-01 Critical, repaired.** 0 false certificates in 5,640 pairs after the fix. Forged IR/SSA and altered bytes are refused. |
| Availability of the MCP server | 100-proof bursts, 1,500-proof runs | **CA-08 High, repaired** (9.0 server process aborted in 5 of 8 bursts). **CA-02 High, repaired** (proof requests timed out after ~240). |
| MCP authorization | Every advertised tool called against approved, unapproved and private-record canaries, stdio and authenticated HTTP, writes on/off | 0 disclosures in 545 calls. Approving a project does not expose its private evidence (`Evidence unavailable`). See `MCP_VERIFICATION_REPORT.md`. |
| Legacy grants | Store written by the real 8.1 code, upgraded by 9.1 | Default deny confirmed: grants held, MCP empty, CLI re-approval blocked, 8.1 server also denied, sharing decisions preserved. A migration that cannot write leaves the original byte-identical. |
| Offline privacy | `sandbox-exec (deny network*)` around CLI, Lua, approval, MCP session and Z3 proof; control connection | All succeed offline; control outbound connect fails with `EPERM`. Static sweep: the only network API in GHOST code is the loopback HTTP MCP server (`127.0.0.1`, bearer token compared in constant time, Host and Origin validation, 64 KiB request limit). |
| Repository independence | Relocated app run with kernel-denied reads of the development checkout | All functions work. See `PACKAGING_VERIFICATION.md`. |
| Guest isolation | Source review of `Sources/GhostEMU` and rerun of the leaf suite | Unicorn has no host syscall bridge. Admission allows only straight-line arithmetic leaves (no branches, calls, syscalls). Every step must start on an admitted instruction and end on its admitted successor, so a Capstone/Unicorn decoding difference is caught. Memory hooks fault outside named regions. Interrupts stop execution. Step and wall-clock budgets apply. This is restricted function emulation, not program or OS emulation. |
| Debugger | Rerun of `Sources/GhostTrace/fixture.py --launch-fixture` | Breakpoint, register read, instruction and source step, watchpoint (value 22 for input 5), clean exit. It is a fixed development script against one SHA-256-pinned fixture: no debugger UI, MCP tool, attach or concealment. macOS debugger authorization is unchanged. |
| Language analyzers | Source review | No process spawn or `eval` on analyzed content; launchers run Node with `--permission` and read access limited to the bundle and the input. |
| Parser memory safety | `tests/claude_audit/parser_fuzz.py`, ASan+UBSan GhostCLI, 46 seeds, 8 jobs, 1,200 s | 83,840 executions (14,890 native under sanitizers, 61,623 Lua, 3,706 JVM, 3,621 Python), 0 sanitizer reports, signals, hangs or unexpected exits; slowest input 0.21 s. For comparison, the 8.1/9.0 campaign (`tests/audit_corpus.py`) runs 41 inputs per parser. |
| Thread safety | ThreadSanitizer | Not rerun in 9.1 beyond the existing `scripts/audit-threads.sh`. The Z3 race (CA-08) is a WASM-runtime race that TSan cannot observe. |

Residual risks: an attacker with write access to the local account can replace trusted executables or the store (documented trust boundary); the ad hoc signature gives no publisher identity; no notarization.

# Operation Ascension security verification

The two Operation Integrity critical regressions remain release gates. Native proofs now compare both saved IR and SSA to a fresh lift bound to the approved source digest and project identity. Local review now pauses effective historical grants whose origin cannot be established. A missing approval field still defaults to private. Migration, grant review and old-client behavior were tested against disposable earlier registries. The SQLite visibility revision still gates tool and resource delivery. Read authorization and record sharing remain independent. [Proof soundness](FORMAL_PROOF_SOUNDNESS.md) · [Grant review](LEGACY_GRANT_REVIEW.md)

New memory analysis follows only a bounded initialized local frame. The optional Unicorn loader validates a captured digest, full instruction coverage within its single supported leaf section, bounded guest memory and permitted register effects. Approved instrumented fixtures passed independent arithmetic and native oracles. The loader exposes no system calls, imports or host execution role. Snapshot ownership, terminal fault replay and x86-64 stack alignment remain tested. [Guest contract](EXECUTION_VERIFICATION.md)

The signed package passed fixture-only MCP transport and local backup checks, deliberate grant withdrawal, and packaged static inspection under a restrictive network profile. ASan/UBSan, bounded grammar-blind parser tests and concurrent ThreadSanitizer C ABI calls completed. Moderate or low probability defects outside tested domains remain possible. The local filesystem owner and analysis dependencies remain trusted. Audit retention is bounded. Full dependency and host isolation assurances require wider verification. [Sanitizer and corpus trace](../dist/v90/sanitizer-guard.log) · [Offline checks](../dist/v90/offline.json)

# Operation Integrity security audit

The most consequential authorization finding concerned old SQLite schemas. A missing approval column became an implicit grant. The repaired migration defaults to private and keeps explicit existing grants. Users of already-migrated workspaces must review inherited approvals locally in offline mode. The schema contains insufficient history to safely change them automatically. A second fix makes delivery conditional on a durable visibility revision. A third commits an authorized annotation alongside its successful audit entry. [Reproduction and recovery](STORAGE_AUDIT.md)

| Boundary | Independent evidence | Residual exposure |
|---|---|---|
| Original files and local imports | Hashes before and after SDK reads, edits and guest fixtures. Non-regular files and conflicting PE ranges were tested through the production CLI. | The OS account owns the file, registry, cache and analysis process. |
| Native memory safety and concurrency | ASan/UBSan on the native regression suite. A separate TSan binary made 192 C ABI calls across six simultaneous threads on two architectures with identical results. The initial seven-seed campaign ran 287 cases in 21.52 seconds. Extending it to compiled ELF and Wasm, both PE widths and raw ARM64 produced 492 cases from 12 seeds in 27.08 seconds summed over the measured batches. The final packaged-reader and sanitized-native rerun completed the same 492 cases in 25.59 seconds. | Fixed seed and finite time. No coverage-guided marathon or proof of memory safety. Language processes use Node diagnostics. Capstone is a prebuilt library. |
| Defensive parser sampling | Language suites exercised 4,666 Lua, 3,403 Python, 4,524 JVM and 121 Wasm input prefixes, plus seeded mutations. The new independent campaign used the real CLI, copied bytes and bounded process times. | Accepting mutated input is legitimate when it remains parseable. The smoke campaign tests process behavior and result envelopes, without an independent interpretation for each mutation. |
| Guest session isolation | Bounds, W^X, terminal faults, snapshot identity, lifetime fuel and restore were verified on owned inputs. Guest image loading checks fixture identity. | Trusted local Unicorn and its JIT are part of the trusted computing base. These tests cannot certify that third-party native code is free of defects. |
| Network and privacy | A kernel profile denied even a loopback socket with EPERM, while packaged Mach-O, Lua, Python and Java inspection still succeeded and preserved fixture hashes. Tested offline startup denial and live withdrawal. | The controlled run exercised a system-enforced profile. The MCP worker pool uses same-process Node worker threads. Universal per-worker OS sandboxing is unverified. Remote clients can retain authorized responses. |
| Tool names, input and metadata | Strict structured SDK declarations, hex addresses, invalid-property tests on 93 tools, 83 private-project denials, directive-like text returned literally, no file-path parameter for remote imports. | Server framing separates metadata from operations. An external client's interpretation of arbitrary text remains outside Ghost's control. |
| Credentials and logs | Local HTTP checks timing-safe bearer digest, Host, Origin and loopback. SwiftUI uses Keychain APIs. Test credentials are disposable. | No interactive test of a user's Keychain. A service credential is shared by its holders. Project logs have bounded retention and lack tamper-evident external storage. SQLite and backups are readable by their owner. |
| Extensions, archive and dependencies | Local declarative extension allowlists, size limits, explicit preview/apply for interchange, hash-pinned Node archive, checked Node license and CycloneDX dependency inventory. Offline npm audit returned zero cached findings. | Advisory freshness, third-party authorization, full supply-chain review and distribution signing are independent gates. The local cache gives no current vulnerability attestation. |

The original threat model distinguishes local trusted administration, hostile input bytes and remote clients. The critical false-proof fix protects consumers of inconsistent derived data. It does not authenticate a workspace after arbitrary same-user edits. Ordinary control-plane approvals apply to new data releases, including evidence sharing. The final GUI share confirmation was cancelled after automatic approval review rejected disclosure. Backend tests exercised independent opt-in sharing in a different temporary database. [Threat model](THREAT_MODEL.md) · [Audit findings](AUDIT_TRACKER.md) · [Controlled offline run](../dist/v81/offline.json) · [Corpus](../dist/v81/corpus.json) · [Thread checker](../dist/v81/threads.log)

# Defensive verification for the GHOST 8.0 engineering checkpoint

The review covered native format and address bounds, Lua parser ceilings, guest fixture trust, proof limits, project storage, resource budgets, extension admission, signing, and MCP authorization. It evaluated code and ran scoped negative tests. It does not establish absence of defects.

| Finding | Resolution and evidence |
|---|---|
| A lexical macOS path alias blocked offline Lua helpers in an otherwise valid 7.0 build. | Canonical launch roots are used. Relocated, symlinked and space-containing package paths passed CLI and MCP verification without broadening the file allowances. |
| The built CLI claimed a higher minimum OS version than the app. | CMake now targets the app's declared 14.0 minimum. The clean package test checks inner Mach-O load commands and app metadata together. Tested host remains macOS 27.2.1. |
| Proof of local memory required nonoverlap and initialized values. | Four- and eight-byte stack slots record width. Overlaps, out-of-frame paths and uninitialized uses remain partial. A compiled mixed-width alias case stops reconstruction on both architectures. |
| The transport bounds differed and result size counted UTF-16 units. | HTTP and stdio use 64 KiB input ceilings. Logical replies use a UTF-8 byte ceiling. Oversized stdio data closes the input promptly. |
| Project enumeration did not recheck each returned grant. | The delivery path checks every returned project alongside the normal input and Atlas result checks. |
| Annotation writes could race the persisted offline flag. | All five opt-in write tools use one SQL statement to check approval, offline status and emergency enable before committing the note. Negative tests exercise each condition. |
| Runtime discovery depended on the developer's Node installation. | The app uses the pinned official Apple Silicon Node release with relative resolution, clean launch environment, upstream license and a component inventory. Invalid archives are rejected, and test preload hooks remain inactive. |
| Guest mapping introduces a new input and execution boundary. | Admission is a pinned local fixture, with protected code, unmapped guards, bounded reads, deterministic replay, and rejection of aliases, W^X, dependency requirements and changed source. All 64 compiled image observations matched the independent reference. |

## Verification commands

~~~sh
scripts/guard.sh
node tests/write_gate.mjs
node tests/mcp_budget.mjs
node tests/permissions.mjs
node tests/protocol.mjs --http
dist/GHOST.app/Contents/Resources/ghost-node tests/packaged-runtime.mjs
.deps/bin/python -I tests/emulation_image.py
~~~

Guard builds the native engine with AddressSanitizer and UndefinedBehaviorSanitizer and runs the native and format fixtures, including seeded mutations and truncated binary and bytecode checks. HTTP testing uses a temporary loopback registry and token. The Unicorn fixture suite requires normal local JIT permissions.

## Residual limits

- Parser tests cover specific malformed inputs, mutation and truncation corpora. Continuous coverage-guided fuzzing and parser sandboxing for every platform remain open.
- Authorization covers a registry trust domain. Separate accounts and clients require explicit registry isolation. Existing files and audit log rows trust the owning user. Secure client identity, tamper-evident audit trails and per-client credentials remain open.
- Worker concurrency and deadlines are bounded. Memory use prior to serialization can still grow with an approved report.
- The release is ad hoc signed. Broader compatibility tests, independent distribution signing and notarization remain outstanding.

[Threat model](THREAT_MODEL.md) · [Results](IMPLEMENTATION_REPORT.md)
