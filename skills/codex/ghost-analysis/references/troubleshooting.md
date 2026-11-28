# Troubleshooting

| message | meaning and action |
|---|---|
| `Project unavailable or access revoked` | The user has not approved the project in GHOST, or revoked it. Ask the user. Do not retry. |
| `Stale reference: analysis revision is now ...` | The project was re-analyzed. Run `ghost_analyze` once for fresh references. |
| `Ambiguous function name X: ...` | Use one of the listed addresses. |
| `Analysis queue full` | Too many concurrent requests. Wait, then send fewer, larger batches. |
| `Per-minute request budget reached` | You are polling. Batch instead. |
| `MCP disabled by the private offline setting` or `MCP access disabled locally` | The user turned GHOST access off. Stop and tell them. |
| `Tool not found` for a legacy name such as `ghost_disassemble` | The server runs the Compact profile. Use `ghost_evidence` (`ins:` refs) or ask the user to start the Full profile. |
| `formal.status: "unsupported"` | At least one function is only partially modeled. Report it; it is not evidence of equivalence. |

Discovery: `codex mcp list` (Codex) or `claude mcp list` (Claude Code) should show `ghost`. The skill is named `ghost-analysis` (`/skills` in Codex).
