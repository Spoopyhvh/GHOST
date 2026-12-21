# GHOST 3.0 roadmap

The checkout was imported into local Git after the independent 2.0 baseline. The tag ghost-2.0-baseline preserves the original source. Baseline command output is in dist/v3-baseline/checks.txt. Authenticated HTTP was also rechecked against the original executable. The recorded baseline has 44 read tools and 504 native semantic comparisons.

| Milestone | Dependencies | Acceptance criteria | Status |
|---|---|---|---|
| 1. GhostLua | 2.0 snapshot format, reusable Lua parser | Parse source and stock bytecode versions, preserve byte and source provenance, surface captures and CFGs. Verify shipped fixtures with an independent compiler or VM listing. | Delivered source and stock loaders. Six bytecode versions verified. Luau and full decompilation remain open. |
| 2. Static Lua simplification | 1 source trees and scope | Apply edits with explicit spans and conservative semantics. Verify equivalent results and preserve original bytes. | Delivered provenance and differential tests. Advanced restructuring remains open. |
| 3. Native decompiler | 2.0 scalar CFG and SSA | Add exact-width 64-bit data flow, test wrapping and comparisons against source. Record opaque memory and unsupported instructions. | Full-width scalar paths delivered. 1,296 independent cases passed. FP, SIMD and advanced memory remain open. |
| 4. GhostEMU | 3 deterministic scalar semantics | Step a bounded isolated CPU model, expose registers and trace, reconstruct known arithmetic. Explicitly identify missing architectural state. | Local scalar interpreter delivered and tested. Full ISA and mapped guest memory remain open. |
| 5. GhostSYM | 4 and bounded test domains | Validate path coverage and feasibility on mathematical fixtures. Label exhausted search. | Local finite-domain feasibility and DAGs delivered and tested. SMT and state merging remain open. |
| 6. Metadata | 2.0 symbol and debug stores | Preserve raw symbol names while exposing discovered metadata with provenance. | Itanium demangling and Mach-O inventory delivered. Complete Swift and ObjC runtime graphs and fixup resolution remain open. |
| 7. Comparison | 3 normalized operations | Verify stable matching under source changes and separate exact bytes from inferred matches. | Existing matching and diff verified with width-aware fingerprints. Cross-optimization and cross-ISA matching remain open. |
| 8. Privacy | 2.0 SQLite grants | Offline mode gates active and new MCP sessions, hash verification and local request export, network-denial tests. | Delivered. Live disable, digest mismatch, export, original integrity and Lua network denial passed. |
| 9. Native workspace | 1–3 analyzers | Open source and bytecode, inspect functions and annotated edits, reopen a saved private Lua project. | Lua representations and MCP activity delivered. Native source, bytecode display and activity interactions verified. Dedicated execution, configurable layouts and command palette remain open. |
| 10. Extension SDK | 1 and snapshot schema | Version and validate explicitly provided offline extensions. Include example and test incompatible versions. | Versioned local declarative reporting, example and tests delivered. Other extension interfaces remain open. |
| 11. MCP 3.0 | Each completed analyzer | Preserve original discovery schemas, grant and revoke access, test each new tool over both transports. | 62 reads and original five writes. Both transports and Codex tested. No remote execution sessions or live ChatGPT account verification. |
| 12. Verification | Every implemented milestone | Run native baseline, compiler oracles, Lua mutation tests, offline tests and transport checks. | Native and Lua corpus, compiler oracles, sanitizer, mutations, authorization and replay passed. Continuous fuzzing remains open. |
| 13. Performance | Verified functional pipeline | Measure native repeat saves and Lua throughput on this host. Investigate regressions. | Measured native cold and capped input plus Lua and local execution throughput. Cache uses per-report revision. Major parallel scheduling and indexing remain open. |

## Checkpoints and evidence

The baseline is tagged ghost-2.0-baseline. Native widths are in da3ee8b, Lua source and correlation in 4d5dde6, metadata in daf66a1, and Lua bytecode in 8107467. The release combines those checkpoints with the native workspace, project storage, privacy, SDK, CLI and MCP integration. Detailed test results and deferred work are linked in the implementation report.
