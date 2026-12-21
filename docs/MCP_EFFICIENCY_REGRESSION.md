# Titan MCP efficiency regression

The same deterministic A/B harness ran against release fixtures and clean synthetic stores on the development Mac. The strict quality check reported zero failures for both versions. Catalog and response measurements below use single-copy model-facing JSON.

| Measurement | 9.2 | Titan |
|---|---:|---:|
| Compact / Standard / Full read tools | 8 / 32 / 96 | 8 / 32 / 96 |
| Compact catalog bytes | 8,674 | 8,894 |
| Requests, granular / Compact | 82 / 12 | 82 / 12 |
| Compact response bytes | 21,877 | 21,937 |
| Compact estimated response tokens | 5,470 | 5,485 |
| Estimated response-token reduction vs granular workflow | 80.6% | 80.4% |

The extra evidence references increased the Compact catalog by 220 bytes and the measured workflow responses by 60 bytes. Actual Codex input token usage was unavailable. The measurements include a changed host workload, so the latency differences in these files cannot establish a speedup. Function analysis retains a concise default and deeper evidence is requested through the existing paged ghost_evidence interface.

[9.2 protocol run](../verification/titan/mcp-9.2.json) · [Titan protocol run](../verification/titan/mcp-candidate.json) · [Paired engine performance](PERFORMANCE_REPORT.md)

The final integration gate also ran the six-workload persistent-cache benchmark. Cold, fresh-server warm and same-server warm observations and response sizes are recorded per request. [Final cache run](../verification/titan/cache-candidate.json)
