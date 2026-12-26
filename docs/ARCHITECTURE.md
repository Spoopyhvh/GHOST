# Architecture

~~~mermaid
flowchart LR
  File[Selected immutable file] --> CLI[GhostCLI]
  CLI --> Native[GhostCore C++]
  CLI --> Lua[GhostLua static parsers]
  Native --> Snapshot[Versioned JSON snapshot]
  Lua --> Snapshot
  Snapshot --> UI[SwiftUI workbench]
  Snapshot --> Store[SQLite snapshot and approvals]
  Store --> MCP[Bounded MCP workers]
  Store --> SDK[Local report manifests]
  Native --> EMU[Local scalar transition model]
  EMU --> SYM[Local bounded finite-domain analysis]
~~~

JavaScript implements GhostLua and the local scalar tools. GhostCLI keeps the native C ABI unchanged and delegates explicit Lua mode to the installed GhostLua launcher. The subprocess returns one snapshot envelope with an optional Lua report. The same envelope is saved and read by the SwiftUI workspace and approved MCP requests. Lua source spans use byte offsets. Lua bytecode rows retain PC, raw word, file offsets and source lines where supplied.

The local scalar evaluator consumes address-linked GhostCore IR and follows observed successors. It records before/after register and promoted stack-slot changes, plus in-memory checkpoints and PC breakpoints. Its finite-domain companion builds width-tagged expression DAGs and groups concrete outcomes by branch sequence. Budgets stop exploration, and each result measures completed cases within the explicitly supplied input domain.

## GHOST 5.0 research services

~~~mermaid
flowchart LR
  Snapshot[Immutable snapshot] --> IR[Observed instructions and SSA]
  IR --> Meaning[Behavior and dependence evidence]
  IR --> Proof[Bounded scalar proof]
  Snapshot --> Records[Hash-linked observations]
  Records --> Case[Attributed hypotheses and revisions]
  Snapshot --> Atlas[Explicitly indexed approved projects]
  Meaning --> Views[Native views and MCP tools]
  Proof --> Views
  Case --> Views
  Atlas --> Views
~~~

GhostIntelligence derives bounded function claims from existing CFG and SSA observations. GhostFlow preserves operand and definition provenance and labels modeled control dependence as possible. GhostEvidence stores immutable observations separately from analyst-authored revisions. Cases can link exact evidence revisions as support or contradiction without changing the evidence. Atlas requires local indexing and filters by live grants and snapshot revision at query time.

The new analyzers reuse the existing snapshot, save and MCP authorization pipeline. Compare-functions proofs check both projects and compile only compatible straight-line scalar projections. Pure mathematical proof tools take bounded JSON and no file paths. JS and Wasm helpers process bytes locally under the same Node permission model as Lua. The Unicorn lab is an independent optional local CLI.

## The analysis boundary

GhostCore is a C++23 static library with a C ABI. Its input is a byte span, an explicit format mode and a slice index. Its output is an owned UTF-8 JSON document. Callers release it with ghost_free. A small Objective-C++ adapter serializes the results using Foundation. The normalized instruction and image types have no Foundation or Capstone dependency.

GhostCLI links GhostCore and reads at most 128 MiB. GhostUI is a separate SwiftPM executable. It snapshots the selected file, hashes the analyzed bytes and runs the bundled CLI on a background task. This process boundary keeps a parser failure out of the window process. The UI owns navigation, selection, graph layout, hex paging and annotation editing. Cancel terminates the current analysis subprocess.

GhostMCP uses the official TypeScript SDK v2 from JavaScript ES modules. Import happens locally through the project manager, which sends the captured bytes to GhostCLI over stdin. A single SQLite row holds the original bytes and the matching analysis report. Import has a 30-second timeout and a 64 MiB output limit. MCP reads the committed result. A row revision keeps the worker cache independent of writes to the request audit table. The registry stores a separate raw file digest. Graphs, instruction decoding, lifting and discovery execute exclusively in GhostCore.

## Parsing and control flow

Reader validates offset and length before creating a subspan. Mach-O commands also have command-local readers. FAT offsets are relative to the complete input. Reported file offsets include the selected slice offset. Image virtual addresses, section lengths, offsets and branch targets use hexadecimal strings at the JSON boundary. Section permissions use the bit values 1 for read, 2 for write and 4 for execute.

The linear decoder walks selected instruction sections and emits an explicit unknown record when Capstone rejects bytes. An independent worklist follows direct branches, calls and fallthrough from discovered entries. The worklist stops at returns, known traps, undecodable bytes and unresolved transfers. The caller supplies a budget of 1–65,536 instructions per traversal. The default is 32,768. The legacy C entry point delegates to the budget-aware implementation. Object-file instructions with a pending relocation retain the unresolved operand and do not contribute a direct target.

Discovery combines entry points, Mach-O function-start deltas, code symbols, ELF function symbols and direct calls. Function ends are inferred from the next entry or the end of the decoded section. The CFG partitions the linear stream at direct targets and transfer boundaries. Edges connect established intraprocedural blocks. Reachability starts at the function entry. Calls and external or indirect transfers require separate interpretation. Registers and stack-pointer writes are decoder observations. ABI hints come from executable format and architecture.

## Whole-function analysis

GhostCore serializes schema 2. The original block-local lift remains in the snapshot for existing consumers. Each function adds a semantic object with a status, its scope and address-indexed records. The semantic pass admits at most 1024 instructions and 256 blocks per function. Larger functions keep their ordinary disassembly and CFG.

ScalarIR maps a subset of ARM64 and x86 instructions to 32-bit and 64-bit register operations. Full-width lifts retain canonical registers, zero extension, width-aware conditions and exact hexadecimal constants. Comparisons record operands, width and signed/unsigned predicate. A forward must-analysis verifies the comparison still supplies the branch flags along every incoming path. Unrecognized operations record their address and prevent full reconstruction. Stack promotion admits aligned four-byte SP-relative slots inside an ARM64 leaf frame when depth agrees across predecessors and each modeled return restores SP. On SysV AMD64 it also checks the save, establishment and restoration of a conventional frame pointer and models aligned four-byte leaf red-zone slots. Reads of an uninitialized slot or a conflicting frame state force a partial result. External memory remains opaque.

Flow computes reachability, dominators on observed edges, and postdominators from a virtual return exit. Postdominators are withheld on open graphs. Dominance backedges identify natural loops. Intersecting forward and backward reachability partitions the bounded graph into strongly connected components.

Semantics computes live-in and live-out sets to a fixed point. It assigns an SSA version to each definition, inserts live phi nodes at joins, and records predecessor-specific operands. An instruction address accompanies each definition and use. A sparse worklist propagates exact width-aware constants through copies, arithmetic and merges. Return and branch uses seed a backward mark that removes unused scalar definitions from emitted statements. The printer emits nested conditionals, early returns and supported loops. Overlapping regions fall back to block labels and explicit transfers. Unsupported behavior falls back to the partial lift with separate diagnostics.

The interval digest covers bytes including padding. A second digest exists only for modeled functions. It covers the ISA, reachable block ordinals, normalized operations, register names, constants, predicates and transfer directions. It excludes absolute instruction addresses and no-ops. Matching exposes byte equality, equality of this scalar projection or symbol-name evidence independently. Diff pages anchor unchanged blocks and align intervening instruction or pseudocode sequences.

## Storage and permissions

The default database is projects.sqlite3 in the current user's Library/Application Support/GHOST directory. GHOST_STORE selects an independent local registry. IDs hash the format mode, slice index and original file contents. A nondefault traversal budget adds a namespace to this hash. Imports reuse a matching engine revision. A new revision replaces the report atomically while preserving existing notes and grants. Renaming a function or annotating an address writes only the notes table. Revocation clears a grant and preserves the local snapshot. Approval from the UI rechecks the analyzed content hash before sharing it.

Each server process is one trust domain. Stdio relies on the local user's authority to launch the process. HTTP requires a bearer token and binds to IPv4 loopback. Browser-origin requests are rejected. The SDK validates Host and implements the transport. A separate database and server instance can isolate another trust domain. The default server advertises 80 read-only tools. GHOST_WRITES=1 adds five project-only annotation tools. Settings can store a loopback credential in Keychain on explicit request.

Read tools run on four worker threads. Each worker keeps one decoded snapshot in memory, checks the grant per request, and can be terminated on cancellation or a ten-second deadline. The main thread checks the grant again before returning a read result. Saturation returns an error so the client can retry. Tool results use structuredContent and a JSON text equivalent. HTTP request bodies are capped at 64 KiB. Tool inventory, local files and shell commands are separate capabilities. The MCP schemas accept project IDs and bounded inspection parameters.

Local dSYM attachment checks the Mach-O UUID in the selected architecture using Apple’s LLVM dwarfdump on a size-limited, private copy. It commits address intervals and selected DWARF declarations together. Sources are represented by basename and coordinates. The server has no tool that accepts a debug-file path. The local annotation history retains up to 256 edits per project. Undo and redo check the current value and replay inside a SQLite transaction. [LLVM dwarfdump reference](https://llvm.org/docs/CommandGuide/llvm-dwarfdump.html)

## Dependencies

Capstone 5.0.6 supplies the reference decoder. Foundation supplies JSON serialization. SwiftUI and Canvas draw the desktop workspace. Node's SQLite binding supplies transactional persistence. npm pins the MCP SDK and its transitive packages in package-lock.json. Code in binaries is never launched by the analysis path.

## 6.0 and 7.0 additions

~~~mermaid
flowchart LR
  Capture[Captured read-only bytes] --> Core[GhostCore and Capstone]
  Capture --> Languages[GhostLua and static language readers]
  Core --> Store[(SQLite snapshots and annotations)]
  Languages --> Store
  Store --> Plan[GhostVM static image plans]
  Store --> Index[(GhostKnowledge and Atlas)]
  Store --> Local[GhostScript and GhostBridge]
  Spec[Explicit finite-array specification] --> Proof[GhostProof and Z3]
  Proof --> Replay[Independent concrete witness replay]
  Store --> Grants[Live project grants]
  Plan --> Grants
  Index --> Grants
  Grants --> MCP[GhostMCP]
  Proof --> MCP
  Store --> App[Native workspace]
  Proof --> App
~~~

GhostCore selects decoder mode and instruction alignment once per input, with A32, Thumb and RISC-V decoding kept separate from native semantic lifting. GhostVM consumes normalized segment or section data and captured file length. GhostKnowledge materializes bounded native observations in SQLite with revision and approval checks. GhostBridge uses content-addressed project identities and preserves the existing transactional annotation history. The standalone fixture emulation lab has no connection to image-plan execution.


## Engineering checkpoint changes

The native pipeline sends aligned-width memory operations from Capstone through stack promotion, SSA and structured rendering. A proof follows the returning value's SSA def-use chain and includes those load/store addresses. It excludes aliasing and external effects. The app uses the same normalized IR to navigate a slot load back to its reaching store. Overlapping widths are rejected before SSA rather than promoted to unrelated variables.

The pinned guest lab reuses the static image plan, then maps only its reproducibly compiled freestanding fixture with bounded guest permissions. Apple LLDB follows its own authorized local workflow and does not share a guest session. Bundled native helpers and GhostMCP resolve their Node runtime relative to the signed app. [Threat model](THREAT_MODEL.md)

## 8.1 integrity boundaries

Local project bytes, derived instruction IR, saved SSA, formal results and user annotations have distinct lifetimes. Byte-sensitive evidence capture checks the snapshot BLOB. Native formal translation checks the producer revision and consistency of the returned value with the ordered instructions. SQLite permission withdrawals advance a revision checked when a completed response is admitted to the audit log. A successful annotation and its audit row commit together. Guest replay restores virtual state while the session's lifetime instruction budget continues to decrease. Reproducible source and app payload manifests provide a separate build-time identity for the distribution. [Audit and underlying evidence](INDEPENDENT_AUDIT_REPORT.md)

## Operation Ascension

The native IR represents a single machine instruction with explicit value write effects. Predicate operands carry their producer family, width and architecture across joins. Byte-level local stack SSA keeps independently addressed definitions when two modeled ranges overlap. The native proof handler verifies project identity, obtains a fresh lift and compares stored evidence before translating the returned projection. Legacy grant review sits in the SQLite store and suspends delivery at its established approval gate. The one opt-in function context tool composes existing analysis and evidence readers with bounded pages. SwiftUI displays measured coverage from those same normalized records. [Native and formal model](DECOMPILER_COVERAGE_REPORT.md) · [Live access](LEGACY_GRANT_REVIEW.md)

## Operation Titan native path

The decoder emits absolute byte offsets and architecture-specific operand metadata. Before reconstructing a function, GhostCore compares decoded bytes to the selected original slice and validates the block partition. Scalar effects feed register and confined-memory SSA. The typed integer expression builder consumes width-tagged effect operands. Its emitted assignments retain the defining SSA ID and source address. Unsupported functions retain diagnostics.

GhostIntelligence computes selected frame dependencies, alias intervals, observed object field ranges, register constraints and calling-convention observations from saved reports on demand. Compact evidence queries reuse the existing authorization and response-budget path. Formal proof replay independently re-lifts original captured bytes before translating a supported function.

[Instruction evidence](LLIR_SPECIFICATION.md) · [SSA](MLIR_SPECIFICATION.md) · [Integer expressions](HLIR_SPECIFICATION.md)
