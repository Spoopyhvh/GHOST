# Remediation and recovery

The baseline is recoverable at `ghost-8.1-audited-input`, also tagged `ghost-8.0-engineering-preview`. Its working tree was clean. The audit used a detached build, fresh SDK sessions, owned compiler fixtures and disposable databases. Existing user projects were outside the test inputs. The Git history preserves intermediate semantic, authorization, guest, packaging and UI changes separately.

| What changed | Why the repair belongs at this layer | Verification |
|---|---|---|
| Proof translator and saved-project proof entry point | Every caller must bind a proof to validated operations and assumptions. The MCP handler can check the stored producer on both sides. | Compiled counterexample on the old checkout, nine new solver checks, real SDK certification and rejection. |
| Parser, function discovery and CLI | Header ownership, instruction byte order and descriptor type are known before higher-level reconstruction. | LLVM comparisons, PE layout controls, six CLI input cases and sanitizer regressions. |
| Lua, JS and Wasm front ends | Interpretation requires a dialect, lexical environment or relocation state that a renderer cannot infer later. | Original compiler/runtime values for new Lua and JS cases, LLVM relocation listing, nine JS/Wasm assertions. |
| SQLite store, migrations and MCP authorization | Transactions can synchronize grants and successful audits across clients and processes. A surface-only check would miss another reader or writer. | Two-connection withdrawal schedule, actual failed wire write, interrupted save, backup and migration tests. |
| Guest test laboratories | Ownership, terminal diagnostics, ABI entry and remaining lifetime budget are part of the machine session. | Session, replay and isolation tests on both architectures alongside independent formula and compiled oracles. |
| Address navigation | Section-relative addresses can be ambiguous even in valid files. | Structured refusal in the API and a checked mapping in the native UI. |

## Existing workspaces

Back up the live SQLite database through the SQLite backup API before upgrading. The old and new tests used independent copies. Older snapshots remain readable. Save from the intact original to refresh derived analysis before requesting native proofs. The producer revision gate applies to both operands. Reanalysis preserves the project identity and existing grant, annotations and attributed evidence. Stored conclusions retain their original creation provenance. [Migration and operator recovery](STORAGE_AUDIT.md)

During integration, a new server with a still-installed 8.0 native helper correctly withheld a stack proof. Rebuilding the matching components restored the expected result. The preserved interim protocol and relocation logs document actual failures. Regression expectations for earlier supported programs were retained. Run the complete suite on the matching packaged components. [Finding-by-finding record](AUDIT_TRACKER.md)

The extended deployment check required two more localized fixes. The Z3 guest program-name field now receives an ASCII label even when the host path contains Japanese text. The signed bundle passed both CLI and SDK proofs there. SwiftUI now gives a Lua prototype and representation their own lazy-list identity. The owned f2 prototype showed its six statements in the native UI after repair. [Packaging audit](PACKAGING_VERIFICATION.md) · [Desktop regression](DESKTOP_AUDIT.md)

The final Lua holdout exposed a compiler-specific interaction between edits to dead code and signed-zero pooling. Automatic and explicit 5.1 analysis now retain the original source if a proposed edit cannot preserve that distinction. A historical generated-expression test expected all inputs to receive an edit. Its original interpreter comparison is retained. Separate arithmetic inputs continue to require and exercise actual transformations. [Detailed semantics and comparative results](SEMANTIC_CORRECTNESS_REPORT.md)
