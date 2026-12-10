# GHOST Operation Titan Engineering Preview

The Titan development branch adds native integer reconstruction, instruction provenance and targeted expression, stack, signature and type evidence. Build on Apple Silicon with `scripts/build.sh`, run the default release regression with `scripts/test.sh`, and package a committed development checkpoint with `scripts/package-titan-preview.sh`. The build produces `dist/GHOST.app`, `dist/GhostCLI` and `dist/GhostMCP`.

[Release decision](RELEASE_READINESS.md) · [Reproduced 9.2 baseline](TITAN_BASELINE.md) · [Decompiler coverage](DECOMPILER_COVERAGE_REPORT.md) · [Real-world benchmarks](REAL_WORLD_BENCHMARKS.md)

# GHOST 9.0 Operation Ascension

Engineering Preview for Apple Silicon. Choose **Coverage** in a native workspace to inspect reachable IR, modeled memory and address-linked diagnostics. Use **Settings → Review legacy grants…** to review paused historical approvals and **Back up workspace…** to publish a verified local SQLite backup.

[Release evaluation](DECOMPILER_COVERAGE_REPORT.md) · [Native proof soundness](FORMAL_PROOF_SOUNDNESS.md) · [Lua verification](LUA_SEMANTIC_REPORT.md) · [MCP connection and migration](MCP_SETUP.md) · [Release readiness](RELEASE_READINESS.md)

# GHOST engineering preview

**8.1 Operation Integrity · Engineering Preview.** The [independent audit](INDEPENDENT_AUDIT_REPORT.md) and [release decision](RELEASE_READINESS.md) document the verified scope. Review inherited grants in older migrated registries using [the operator recovery instructions](STORAGE_AUDIT.md).

GHOST is a native macOS workspace for native executables, Lua source and Lua bytecode. Open a compiled program, select a function, and follow its instructions, direct references and control flow. A headless MCP server presents the same analysis to external clients.

## First inspection

Open **dist/GHOST.app**, press **⌘O**, and choose **fixtures/branches-arm64**. Select **_tally** to inspect a loop. Clicking a graph node navigates to its first instruction. Select **_answer** and switch to **Pseudocode** to see a constant return correlated with its machine address.

Use **⌘S** to save a private project. The inspector then accepts names, comments and bookmarks. **Settings → Saved projects** reopens a snapshot and manages its MCP grant. **Approve for MCP** on the toolbar saves and grants access in one operation. The Hex view covers the complete input, with 512 bytes per page. Use Settings before opening a raw file or a specific universal slice.

### Inspect a compiler branch across blocks

Open **fixtures/joins-arm64.o** and select **_choose**. The two paths assign 7 and 19 to the same register. Select **SSA**. At the join, the phi node lists both reaching definitions and their predecessor blocks. **Pseudocode** reconstructs the conditional and addition. Select a statement to navigate to its machine address. Select **_countsum** to inspect a loop-carried value. The **IR** tab and the inspector show which operations Ghost could model.

Save two projects, select a function, and use **Compare** to see differing assembly or pseudocode lines side by side. Each side retains its own addresses. The Project menu can undo and redo annotation edits.

## Investigate an analyzed function

Open the bundled fixture, switch to a modeled function, then choose **Dependencies** to navigate SSA definitions and uses. Save a project and use **Evidence** to capture a machine observation, record a separate analyst note, or resume an investigation. New records are private until explicitly shared. [Evidence and investigations](EVIDENCE.md)

JavaScript and WebAssembly open in their own source and instruction workspaces. GhostProof and GhostSYM solve bounded bit-vector specifications locally. The optional Unicorn lab runs the checked-in ARM64 and x86-64 arithmetic fixtures. [Language reader guide](LANGUAGES.md) · [Execution and proof guide](EXECUTION.md)

## Inspect Lua

Open **fixtures/lua-source.lua** to follow lexical bindings and source structure. Switch between Source, AST, Simplified, Transformations and Control Flow. A transformation includes the original text and justification. Open **fixtures/lua-bytecode/lua-5.4.8.luac** for VM instructions, prototypes, reconstructed statements and directed edges. The reconstruction labels unsupported instructions and retains their original locations. For source with ambiguous grammar, GhostLua accepts an explicit dialect argument such as 5.1 or 5.4.

~~~sh
dist/GhostCLI fixtures/lua-source.lua lua
dist/GhostLua fixtures/lua-bytecode/lua-5.4.8.luac
dist/ghost-project save fixtures/lua-source.lua lua
dist/ghost-project approve fixtures/lua-bytecode/lua-5.4.8.luac lua
~~~

GhostEMU and GhostSYM are local command-line tools for the supported scalar model. On the included arithmetic fixture:

~~~sh
dist/GhostEMU fixtures/joins-arm64.o 0x0 '{"w0":"0x0","w1":"0x23"}'
dist/GhostSYM fixtures/joins-arm64.o 0x0 '{"w0":["0x0","0x1"],"w1":["0x23","0x0"]}'
~~~

## Headless use

From the project directory:

~~~sh
dist/GhostCLI fixtures/branches-arm64
dist/GhostCLI fixtures/branches-fat auto 1
dist/ghost-project save fixtures/branches-x64
dist/ghost-project approve fixtures/branches-arm64
dist/ghost-project list
~~~

GhostCLI emits a JSON snapshot. Its first argument is a path or a hyphen for stdin. The optional second argument selects a format or raw instruction set. Native modes include auto, arm64, x86_64, x86, arm, thumb, riscv32 and riscv64. The third is a zero-based slice index. An optional fourth argument sets the per-traversal instruction budget from 1 to 65,536. The default remains 32,768.

This release reads existing saved snapshots directly. To compute SSA for an earlier snapshot, save the same original bytes again with the same format mode and slice. The default-budget project keeps its ID, grants and annotations. To attach debug metadata, run `dist/ghost-project attach-debug ID /path/to/Program.dSYM` locally. Ghost checks the UUID and selected architecture before committing any declarations or source mappings. Use the content ID printed by the local project manager in subsequent MCP calls.

## Bytecode, mapped images, and proof inspection

Open a supported .pyc or .class file to inspect methods and instructions at captured file offsets. Open a .jar to search class members and methods, including overloads. Try the two `adjust` methods in `fixtures/jvm/example.jar`. Use **Memory Proof** to run the bundled finite-array proof or open a local specification. The inspector distinguishes solver conclusions, explicit assumptions and replayed counterexamples.

~~~sh
dist/GhostCLI fixtures/python/scope311.pyc python
dist/GhostCLI fixtures/jvm/scope17.class jvm
dist/GhostProof compare-memory fixtures/proof/memory-disjoint.json
project=$(dist/ghost-project approve fixtures/branches-arm64)
dist/GhostVM map "$project"
dist/ghost-project knowledge-index "$project"
dist/ghost-project script-run "$project" sdk/examples/instruction-counts.json
dist/GhostLab
~~~

Guest image planning describes proposed mappings and diagnostics. The separate pinned-fixture lab now executes independently compiled freestanding Mach-O code on both ISAs. Use scripts/run-guest-image-lab.sh with the documented typed inputs. The signed app includes its CLI and MCP launchers under Contents/Resources and includes the pinned Apple Silicon Node runtime for analysis helpers. See the [roadmap](MASTER_ROADMAP.md), [language coverage](LANGUAGES.md), [proof model](SYMBOLIC_MEMORY.md) and [SDK](sdk/README.md).

## Build and verify

The shipped Apple Silicon app is portable with its bundled runtime. The source build requires an Apple Silicon Mac, current Apple Command Line Tools with C++23 and SwiftPM support, Python 3 with venv, Node.js 26 with node:sqlite and permission support (tested on 26.13.0), npm, and an initial dependency download. CMake and Capstone install into a project-local Python environment. The Node dependency tree is locked. No existing reverse-engineering application is required.

~~~sh
scripts/build.sh
scripts/test.sh
~~~

The build creates the app bundle, headless CLI, server launcher, project manager, Codex configuration and compiled fixtures in this checkout. The app includes GhostCore via its bundled CLI, Capstone, and the server packages. Its MCP helpers use the Node executable found at build time. Rebuild on the destination host when that path changes. The bundle is ad-hoc signed for local use.

## Project guide

- [Architecture](ARCHITECTURE.md)
- [Privacy](PRIVACY.md) and [security model](SECURITY.md)
- [Migration](MIGRATION.md) and [master roadmap](MASTER_ROADMAP.md)
- [Lua source](Sources/GhostLua/README.md) and [bytecode](LUA_BYTECODE.md)
- [Extension SDK](sdk/README.md)
- [Codex, ChatGPT and Secure MCP Tunnel setup](MCP_SETUP.md)
- [Tool reference and analysis workflows](MCP_TOOLS.md)
- [Implementation plan](PLAN.md)
- [Verification and benchmarks](IMPLEMENTATION_REPORT.md)
- [Coverage and limitations](KNOWN_LIMITATIONS.md)
