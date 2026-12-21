# MCP profiles (GHOST 9.2)

GhostMCP serves one of three tool catalogs. The profile decides which tools are **registered** with the MCP server. An unregistered tool cannot be discovered or called: a Compact server answers `ghost_disassemble` with "Tool not found". The profile is never a substitute for authorization. Every registered tool, compound or legacy, performs the same project-approval, sharing, offline, disable, budget and audit checks.

| profile | tools | catalog bytes (tools/list) | model-facing bytes¹ | use |
|---|---|---|---|---|
| **compact** | 8 compound (+5 writes when `GHOST_WRITES=1`) | see `dist/v92/ab-protocol.json` | ≈2.3k tokens | recommended for Codex and Claude Code |
| **standard** | 8 compound + 24 common granular tools | | ≈6.3k tokens | interactive investigations that need granular control |
| **full** | 88 legacy read tools + 8 compound (+5 writes) | | ≈15.9k tokens | specialized legacy operations, existing clients |

¹ name + description + input schema, the part a client renders for the model. Estimated at 4 bytes per token. The exact byte counts for the release build are in [A_B_BENCHMARK_RESULTS.md](../A_B_BENCHMARK_RESULTS.md).

The 9.1 catalog was 88 read tools (53,812 model-facing bytes). Full keeps every one of them with an identical schema (`tests/audit_mcp.mjs` compares each against the reference when `GHOST_BASELINE_SCHEMAS` is set) and adds the compound tools.

## Selecting a profile
Precedence, highest first:
1. `--profile compact|standard|full` on the GhostMCP command line.
2. `GHOST_MCP_PROFILE` in the server environment.
3. The stored default, set in GHOST.app → Efficiency or with `ghost-project efficiency-set mcp-profile compact`.
4. `full`.

A server fixes its profile at start-up because clients read the catalog once per connection. Changing the stored default affects servers started later. `ghost_get_status` reports the active profile, and the Efficiency workspace lists each running server's profile.

## Standard extras
`get_status, list_projects, get_function, disassemble, decompile, get_cfg, get_xrefs, search_functions, search_strings, read_bytes, get_ir, get_ssa, get_decompilation_diagnostics, trace_dataflow_forward, trace_dataflow_backward, get_function_diff, proof_compare_functions, get_evidence, get_investigation_report, lua_get_function, lua_decompile, lua_get_simplified_source, verify_project_integrity, get_privacy_status` (`server/efficiency/profiles.mjs`).

## Client configuration
Codex (`~/.codex/config.toml`):
```toml
[mcp_servers.ghost]
command = "/Applications/GHOST.app/Contents/Resources/GhostMCP"
args = ["--profile", "compact"]
startup_timeout_sec = 20
tool_timeout_sec = 30
```
A client-side allowlist is optional with Compact, because the server already registers only eight tools. It is useful when Full is required but a smaller surface is wanted:
```toml
[mcp_servers.ghost]
command = "/Applications/GHOST.app/Contents/Resources/GhostMCP"
args = ["--profile", "full"]
enabled_tools = ["ghost_analyze", "ghost_evidence", "ghost_get_ir", "ghost_proof_compare_functions"]
```
Codex's `disabled_tools` was used to give benchmark condition A exactly the 9.1 legacy catalog. See [CODEX_OPTIMIZATION.md](CODEX_OPTIMIZATION.md).

Claude Code:
```sh
claude mcp add ghost -- /Applications/GHOST.app/Contents/Resources/GhostMCP --profile compact
```

## Why the catalog matters
In the installed Codex (0.172, code mode), MCP tools are deferred. The model discovers them by listing `ALL_TOOLS` and pays for the listing in context. The Full listing measured 19,089 tokens, which Codex truncated to its 10,000-token output budget. The Compact listing was 8,463 bytes. Codex appends the server's untrusted-data instruction (about 190 bytes) to every tool description. That text is a security control and is kept, so a larger catalog repeats it more often.
