# GHOST threat model

The 8.1 audit added legacy-grant migration, inconsistent proof inputs, corrupted cached snapshots and revocation during response preparation to the tested threat cases. The [security audit](SECURITY_AUDIT.md) identifies the protection and residual trust assumptions for each boundary.

## Scope and assets

Protect original executable and source bytes, snapshot integrity, private project grants, user annotations and research records, and MCP credentials. The active macOS account owns the app and registry. Files already writable by that account and local programs running with its privileges are part of its trust domain. A separate registry is required for a different client audience.

## Trust boundaries

| Boundary | Data or action | Controls and residual risk |
|---|---|---|
| Files into static analysis | Native binaries, source, bytecode and debug data | Bounds checked readers, complexity ceilings and supported-format diagnostics. Input bytes are opened read-only and hashed on capture. Language helper processes have permission-limited file access and deny network by default. Native readers have finite test coverage. |
| Local snapshot and registry | SQLite bytes, approvals, annotations and their history | New files are owner-only. Project approval and process-wide offline and emergency flags are enforced. Existing directory ownership and permissions remain the operator's responsibility. The database and the audit ring have no cryptographic protection against same-user edits. |
| MCP local and remote clients | Project IDs, pages, typed analysis requests and optional writes | HTTP binds loopback and checks host, origin and a shared bearer. Requests and data results are bounded. Current grants are checked after worker analysis. Annotation SQL checks approval, offline and emergency flags atomically. A client can retain data it already received. |
| Fixture execution | Repository-pinned, freshly compiled arithmetic, array and structure programs | Exact fixture and symbol admission, W^X guest pages, stack and heap guards and bounded traces, wall time and instruction counts. Guest I/O and system calls have no host models. The pinned lab is separate from the app and MCP. |
| Debugging | An explicitly authorized run of the locally built repository fixture | Apple LLDB, ordinary task permissions, no automatic attach, and no sources from imported projects. A launch or pause failure stops the workflow. |
| Proofs and extensions | Typed SMT expressions and declarative reports | Limited expression sizes, solver budgets, independent finite-array witness replay and restricted pipeline operations. Solver results depend on the declared model; no arbitrary code execution. |
| Application distribution | Native app, Capstone and bundled Node | Pin and verify upstream Node archive and expected members. Verify runtime identity in a clean environment and nested/outer signatures. The runtime exception permits JIT for the packaged Node process. Distribution notarization and cross-version host qualification remain open. |

Embedded strings, symbols, source snippets, comments, hypotheses and attribution labels are untrusted display data. They do not grant tool or file access. Reports retain provenance and confidence. A shared bearer does not authenticate distinct remote analysts.

## Resource and network boundaries

GhostMCP accepts bounded input on stdio and HTTP. The analysis pool limits concurrent worker work and execution time. The serialized result limit applies to the data envelope before MCP duplicates text and structured representations. An analysis worker can allocate data before that result check, and the app has no separate application-wide RSS quota. Crash, timeout and unsupported conditions remain visible.

Offline mode blocks MCP and there is no application telemetry. A configured private tunnel makes outbound connections on behalf of its operator. The tunnel only exposes approved results, but authorization to use the endpoint is also required. [Privacy](PRIVACY.md) · [MCP setup](MCP_SETUP.md)

For the 8.1 candidate, the approval revision and WAL transaction delimit successful delivery and edits. An offline local owner can examine a snapshot regardless of remote sharing. A recipient who already received data can keep it. Audit data is bounded and locally mutable. The test suite includes both state transitions and independent evidence consistency checks. [Storage audit](STORAGE_AUDIT.md)
