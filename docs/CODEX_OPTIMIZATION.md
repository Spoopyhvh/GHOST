# Using GHOST efficiently from Codex (GHOST 9.2)

## What Codex exposes (measured on codex-cli 0.172.0)
| quantity | where | available |
|---|---|---|
| input, cached input, output, reasoning tokens | `codex exec --json` → `turn.completed.usage` (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`); rollout `token_count` events (per request and cumulative) | yes |
| MCP tool calls | `--json` `item.completed` items of type `mcp_tool_call` (server, tool, arguments, status); rollout `custom_tool_call` entries in code mode | yes |
| tool output placed in model context | session rollout `~/.codex/sessions/…/rollout-*.jsonl`, `custom_tool_call_output` | yes (exact text) |
| context compaction | `task.compact` telemetry counter (documented); no event observed in these short sessions | not measured |
| task latency | wall time around `codex exec` | yes |
| subscription usage | not exposed | no; GHOST does not estimate it |

The installed Codex runs MCP tools in **code mode**. MCP tools are deferred: the model writes JavaScript, discovers tools through `ALL_TOOLS`, and calls `tools.mcp__ghost__ghost_<name>(args)`. The result object reaches the model only through what the script prints. Observed effects:
- Catalog discovery has a real cost. Listing the Full GHOST tools produced 19,089 tokens, which Codex truncated to 10,000. The Compact listing was 8,463 bytes.
- When a model printed a whole legacy result object, both `content` and `structuredContent` entered the context. Compact tools return only one text block.
- The skill was listed (discovered) in every B session, but the model never opened `SKILL.md` in these short tasks. It called the compact tools directly after listing them.

Measurement harness: `tests/efficiency/codex_session.py` (one session) and `tests/efficiency/codex_ab.py` (bounded A/B set). Results: [A_B_BENCHMARK_RESULTS.md](../A_B_BENCHMARK_RESULTS.md).

## Recommended configuration
`~/.codex/config.toml`:
```toml
[mcp_servers.ghost]
command = "/Applications/GHOST.app/Contents/Resources/GhostMCP"
args = ["--profile", "compact"]
startup_timeout_sec = 20
tool_timeout_sec = 30
```
Full profile (specialized legacy tools):
```toml
[mcp_servers.ghost_full]
command = "/Applications/GHOST.app/Contents/Resources/GhostMCP"
args = ["--profile", "full"]
startup_timeout_sec = 20
tool_timeout_sec = 30
# Optional: narrow what Codex shows the model.
# enabled_tools = ["ghost_analyze", "ghost_evidence", "ghost_get_ir"]
```
Do not register both servers by default. Each catalog costs discovery tokens.

## Skill
Install:
```sh
scripts/install-skill.sh codex          # copies to ~/.agents/skills/ghost-analysis
# or from the app bundle:
cp -R /Applications/GHOST.app/Contents/Resources/skills/codex/ghost-analysis ~/.agents/skills/
cp -R /Applications/GHOST.app/Contents/Resources/skills/codex/ghost-analysis/references ~/.agents/skills/ghost-analysis/
```
Remove: `scripts/install-skill.sh codex --remove`, or delete `~/.agents/skills/ghost-analysis`. To disable without removing, add to `config.toml`:
```toml
[[skills.config]]
name = "ghost-analysis"
enabled = false
```
Verification: on this Mac the skill is installed at `~/.agents/skills/ghost-analysis`. Codex listed it in the developer context of every Compact session (`skillListed: true` in `dist/v92/codex/codex-B*.json`).

The skill (`skills/codex/ghost-analysis/SKILL.md`, 3.7 KB) holds the eight tool signatures and thirteen rules. `references/workflows.md`, `results.md` and `troubleshooting.md` load only when needed. It does not reproduce the legacy tool reference.

## Claude Code
```sh
claude mcp add ghost -- /Applications/GHOST.app/Contents/Resources/GhostMCP --profile compact
scripts/install-skill.sh claude-code    # ~/.claude/skills/ghost-analysis
```
Both clients use the same GhostMCP server, compound tools and engines. Only the skill wording (tool naming) differs. Provider-specific files live in `skills/` and documentation, never in the engine.

## Efficient workflows
See `skills/codex/ghost-analysis/references/workflows.md`. In short: analyze several functions in one call; batch independent questions; start brief; follow `ref`s instead of re-running; pass `known` digests when re-checking; use `ghost_resume` after compaction; stop when the evidence answers the question.

## Troubleshooting
`skills/codex/ghost-analysis/references/troubleshooting.md`. Also check:
- `codex mcp list` shows `ghost`. If tools are missing, check `args` and that the GHOST store has approved projects.
- A plugin hook-config parse error from an unrelated plugin appeared in every session on this Mac (`effortless` `hooks.json`). It is not related to GHOST.
