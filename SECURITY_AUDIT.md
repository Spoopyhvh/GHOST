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
