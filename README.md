# GHOST 2.0

GHOST is a native macOS static binary inspector. Open a compiled program, select a function, and follow its instructions, direct references and control flow. A headless MCP server presents the same analysis to external clients.

## First inspection

Open **dist/GHOST.app**, press **⌘O**, and choose **fixtures/branches-arm64**. Select **_tally** to inspect a loop. Clicking a graph node navigates to its first instruction. Select **_answer** and switch to **Pseudocode** to see a constant return correlated with its machine address.

Use **⌘S** to save a private project. The inspector then accepts names, comments and bookmarks. **Settings → Saved projects** reopens a snapshot and manages its MCP grant. **Approve for MCP** on the toolbar saves and grants access in one operation. The Hex view covers the complete input, with 512 bytes per page. Use Settings before opening a raw file or a specific universal slice.

### Inspect a compiler branch across blocks

Open **fixtures/joins-arm64.o** and select **_choose**. The two paths assign 7 and 19 to the same register. Select **SSA**. At the join, the phi node lists both reaching definitions and their predecessor blocks. **Pseudocode** reconstructs the conditional and addition. Select a statement to navigate to its machine address. Select **_countsum** to inspect a loop-carried value. The **IR** tab and the inspector show which operations Ghost could model.

Save two projects, select a function, and use **Compare** to see differing assembly or pseudocode lines side by side. Each side retains its own addresses. The Project menu can undo and redo annotation edits.

## Headless use

From the project directory:

~~~sh
dist/GhostCLI fixtures/branches-arm64
dist/GhostCLI fixtures/branches-fat auto 1
dist/ghost-project save fixtures/branches-x64
dist/ghost-project approve fixtures/branches-arm64
dist/ghost-project list
~~~

GhostCLI emits a JSON snapshot. Its first argument is a path or a hyphen for stdin. The optional second argument is auto, arm64, x86_64 or x86. The third is a zero-based slice index. An optional fourth argument sets the per-traversal instruction budget from 1 to 65,536. The default remains 32,768.

Version 2 reads existing saved snapshots directly. To compute SSA for an earlier snapshot, save the same original bytes again with the same format mode and slice. The default-budget project keeps its ID, grants and annotations. To attach debug metadata, run `dist/ghost-project attach-debug ID /path/to/Program.dSYM` locally. Ghost checks the UUID and selected architecture before committing any declarations or source mappings. Use the content ID printed by the local project manager in subsequent MCP calls.

## Build and verify

The build requires an Apple Silicon Mac, current Apple Command Line Tools with C++23 and SwiftPM support, Python 3 with venv, Node.js with node:sqlite (tested on 26.13.0), npm, and an initial dependency download. CMake and Capstone install into a project-local Python environment. The Node dependency tree is locked. No existing reverse-engineering application is required.

~~~sh
scripts/build.sh
scripts/test.sh
~~~

The build creates the app bundle, headless CLI, server launcher, project manager, Codex configuration and compiled fixtures in this checkout. The app includes GhostCore via its bundled CLI, Capstone, and the server packages. Its MCP helpers use the Node executable found at build time. Rebuild on the destination host when that path changes. The bundle is ad-hoc signed for local use.

## Project guide

- [Architecture and trust model](ARCHITECTURE.md)
- [Codex, ChatGPT and Secure MCP Tunnel setup](MCP_SETUP.md)
- [Tool reference and analysis workflows](MCP_TOOLS.md)
- [Implementation plan](PLAN.md)
- [Verification and benchmarks](IMPLEMENTATION_REPORT.md)
- [Coverage and limitations](KNOWN_LIMITATIONS.md)
