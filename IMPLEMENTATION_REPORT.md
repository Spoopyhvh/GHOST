# GHOST 7.0 Preview implementation report

GHOST 7.0 Preview continues the GHOST 5.0 Preview repository through the 6.0 analysis checkpoint. Both release references and the audited 5.0 input are in the Git bundle. The build and tests used Apple M4, macOS 27.2.1 and Node 26.13.0.

## Independently verified baseline

The 5.0 source rebuilt from the audited checkpoint. Native tests reproduced 1,800 original machine/source/reconstruction comparisons. The SDK and legacy protocol checks exercised 80 read tools, and the annotation suite exercised all five opt-in writes. The existing 50-case ARM64 and x86-64 Unicorn fixture lab, offline gate, migrations, persistent evidence, investigation history, scalar Z3 proofs, and SSA dependency slicing passed. The native Evidence timeout reproduced on a private fixture. A process sample located a SwiftUI accessibility dependency cycle. [Baseline logs](dist/v67/baseline)

## Delivered changes

| Area | Implemented and checked |
|---|---|
| Guest image inspection | GhostVM plans captured native image layouts and translates addresses. FAT offsets, ELF segment selection, W^X, overlap, zero fill, capture bounds and live MCP revocation were tested. Execution remains in the independent fixture lab. |
| Symbolic memory and formal proof | Z3 solves named finite arrays with symbolic indices, conditional stores, alias queries and explicit assumptions. Exact counterexamples must pass independent replay. The bundled native inspector displayed the sample proof with a disjoint alias result and four solver checks. |
| Architectures | Capstone-based A32 and Thumb raw, RV32 raw and RV64 raw and ELF64. Verified selected encoded control flow and a nonzero ELF image base. Unsupported lift results are explicit. |
| Lua | Conservative fixed-argument tail-call lifting for Lua 5.1–5.4 forwards all results. Four matched compiler and runtime cases verified behavior. The existing 18-fixture bytecode corpus and 12 live listings passed. |
| Static languages | CPython 3.9 and 3.11 and JVM 52.0 and 61.0 support packaged instruction analysis and paginated MCP. Live oracle runs checked 2,113 Python records and 3,340 JVM records. The two new readers rejected 7,927 truncated inputs and handled 600 deterministic mutations. |
| Knowledge and indexing | Native functions, containment, direct transfers, SSA data, symbols and literals use an explicit, revision-bound local index. Tests cover paginated edges and dependencies, private-project exclusion, live revocation and missing-index handling. |
| GhostScript and GhostBridge | Local declarative v2 queries operate on approved reports. Annotation interchange performs preview and atomic import with hash, type, location, integrity, rollback and undo/redo tests. |
| Evidence workflow | A separate Research Records window and multiline editors replaced the failing presentation. Native automation saved and captured a private instruction observation, entered attribution and confirmed its first persisted revision. |
| GhostLab | Nine fixed validation suites produce machine-readable outcomes, measured duration, fixture paths, transcript digests and bounded failure diagnostics. |

## Release checks

- Rebuilt Swift and C++ binaries and verified the Apple Silicon bundle with codesign and plutil. The package includes GhostCLI, GhostMCP and native helper entries. Node 26 is an external dependency.
- Ran the complete regression suite, separate authenticated Streamable HTTP test, original Unicorn lab and Guard suite with AddressSanitizer and UndefinedBehaviorSanitizer. The packaged CPython and JVM tests used the bundled CLI and MCP server with separate temporary registries.
- Codex app-server discovered 88 read tools and called ghost_analyze_function_behavior against an approved fixture. All prior 80 reads and five opt-in annotation tools are present. Only the language record selector extended its original accepted input enum. [Schema comparison](dist/v67/schema-compatibility.json)
- Live ChatGPT verification still requires provisioning a scoped Secure MCP Tunnel in the authorized account workspace and creating the custom server there. [Connection steps](MCP_SETUP.md)
- Timing data reports separate native, Knowledge and proof measurements. [Performance](PERFORMANCE.md)

Verification transcripts and standalone JSON are in the release verification archive. See the [master roadmap](MASTER_ROADMAP.md), [migration guide](MIGRATION.md) and [known limitations](KNOWN_LIMITATIONS.md) for coverage and outstanding work.
