# Operation Integrity II MCP verification (9.1)

| Claim | Independent result |
|---|---|
| 88 default read tools | **Confirmed** on stdio (`tools/list`, 88). |
| Five opt-in write tools | **Confirmed**: with `GHOST_WRITES=1`, 93 tools; the five (`ghost_rename_function`, `ghost_add_comment`, `ghost_create_bookmark`, `ghost_assign_type`, `ghost_set_function_signature`) are the only tools with `readOnlyHint: false`. |
| Authorization defaults to denied | **Confirmed.** `tests/claude_audit/mcp_authorization_sweep.mjs` synthesizes arguments from each tool's schema and calls it with an approved project, an unapproved project in `project` and in `other`, and a private evidence ID. 175 calls (stdio, read-only), 185 (stdio, writes), 185 (HTTP with bearer token, writes): no unapproved project data, no private record, every call naming the unapproved project returned `Project unavailable or access revoked`. Resources `ghost://project/<unapproved>/…` were refused. |
| Project approval does not approve private evidence | **Confirmed**: `ghost_get_evidence` with the private record on the approved project returns `Evidence unavailable`; shared evidence is returned. |
| Real Codex calls | **Confirmed** with the installed `codex app-server`: discovery of 88 tools, a `ghost_analyze_function_behavior` call on an approved fixture, and live revocation (no model inference involved). |
| Schema compatibility | No input or output schema changed in 9.1. `proof_compare_functions` adds `analysisProjectionBits` inside its existing loose output object, and its `scope` text now names the return-register width. |

Latency on the 9.1 bundle (Apple M4): connect 192 ms; p50 0.4–1.9 ms for `get_function`, `decompile`, `get_ssa`, `search_strings`, `list_functions`; first `list_functions` on a 3.6 MB executable 239 ms (report load). 100 sequential proofs: 4.0 s (9.0: 3.8 s).

ChatGPT: not connected. Current official requirements were rechecked (see `RELEASE_READINESS.md`).

# Operation Ascension MCP verification

Default discovery remains 88 read tools and five opt-in annotation tools, with the 8.1 definitions preserved. Fixture-based SDK coverage tested real delivery, malformed calls and live revocation. Codex 0.172.0 discovered the 88 default tools using the signed bundle's GhostMCP, inspected the four-block function and observed denial after revocation. Both stdio and authenticated loopback HTTP were exercised. [Packaged Codex trace](../dist/v90/codex-packaged.log) · [Authenticated HTTP](../dist/v90/mcp-http.log)

Start the server with --function-context or GHOST_FUNCTION_CONTEXT=1 to discover one additional read. It provides paginated instructions, pseudocode, direct CFG, dependencies and independently shared evidence or investigation links for one function in one round trip. It returns producer and source provenance, limitations and revision identifiers. Legacy snapshots, ARM64/x86-64 thin binaries and both universal slices were tested. No additional write privilege follows from enabling this read. Historical grants of unknown origin are paused before any data becomes available. The wire regression verifies private evidence, stale revisions and project revocation. [Function context](FUNCTION_CONTEXT.md) · [Grant review](LEGACY_GRANT_REVIEW.md)

## Current live ChatGPT requirements

This Mac has the built GhostMCP and verified local transports. The task environment has no tunnel-client on PATH and no configured tunnel ID, runtime key or selected profile. The intended ChatGPT workspace, custom-server eligibility and organization association are unverified. The exact remaining owner step is to enable private custom MCP plugins in the intended ChatGPT web workspace and provision or select a Secure MCP Tunnel associated with that workspace and the owning Platform organization. Creation requires Tunnels Read + Manage. The tunnel process and plugin operator need Tunnels Read + Use. Install the official client in the Ghost registry's trust boundary, set its credential through an approved secret mechanism and configure the bundled stdio launcher. Run doctor, confirm polling and create and install the private plugin using the workspace's permitted authentication. The local bearer belongs to the loopback transport. If workspace policy requires OAuth at the MCP application layer, 9.0 needs a supported authorized gateway.

Test one disposable approved fixture in ChatGPT with ghost_list_projects and ghost_get_cfg, confirm both in MCP Activity, then revoke that fixture. A real discovery and tool call are still required for a live verification claim. [Local launch and tunnel commands](MCP_SETUP.md) · [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [Private ChatGPT custom MCP plugins](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [MCP transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)

# MCP verification

The 8.1 SDK client discovered 88 default tools. Enabling annotation writes added five. A deep comparison against discovery on the detached 8.0 server found identical names, inputs, outputs and annotations. Every tool received a real successful request over stdio and authenticated loopback Streamable HTTP. Every tool rejected an unexpected property. All 83 tools whose schema requires a project rejected a valid request after local revocation. Named methods, per-method results and transport logs are joined in the [tool coverage matrix](../dist/v81/tool-coverage.json).

| Contract | How it was exercised | Interpretation |
|---|---|---|
| Discovery and versioning | Maintained SDK client, JSON-RPC initialization at 2025-11-25 and actual Codex 0.172.0 app-server | Codex discovered 88 methods and called ghost_analyze_function_behavior on a locally approved fixture. A second real Codex session used the packaged launcher and observed the next project read denied after revocation. |
| Outputs and identities | Positive cases use structuredContent, source bytes, functions, CFGs, phi nodes, debug types and evidence. Discovery schemas are saved in the verification archive. | Tool delivery, type validation and semantic quality are separate observations. Some earlier tests assert only a nonempty structured result. |
| Read gates | Private and revoked projects, secondary operands, evidence visibility, global indexes and disabling/offline of a live registry | Reads and resources check authorization at completion. See the storage test for a deterministic two-connection withdrawal schedule. |
| Writes | All five opt-in methods on each transport, read-back, rejected writes after withdrawal, original file byte comparison | Changes are limited to project state, including annotations and revisions. The audit-success row shares the mutation transaction. |
| Availability | SDK body rejection, oversized stdio frame, concurrent calls, bounded pages and worker cancellation/deadline code | Four worker slots, 64 KiB ingress, page size up to 256. The data serializer checks 1,500,000 bytes. The SDK wraps both text and structured views on the wire. |
| Client identity | Random bearer, rejected bearer, authenticated SDK and process-local stdio | HTTP credentials identify the service grant. The implementation does not distinguish two people using the same bearer. |
| Privacy | Offline startup denial, emergency disable, late delivery checks and inert directive-like strings in owned fixture | A remote client can retain authorized data. Imported text remains untrusted. A downstream model’s response to that text is outside the server’s guarantees. |

Protocol requests refused by SDK validation or by HTTP authentication can be rejected before project audit recording. Project audit retention is bounded to 2,048 rows and the OS account can edit its own registry. Health or discovery handshakes and a validated lookup returning an empty set are different outcomes. The combined test suite includes output-level comparisons for selected tools. Each tool has its shared limits, schema and access gates tested. Independent semantic validation of every possible field and every page boundary remains open.

## Reproduction

Use a disposable project registry and the matching build. The tests create private fixture stores. Enable loopback access for the HTTP tests.

```sh
node tests/protocol.mjs
node tests/protocol.mjs --http
node tests/permissions.mjs
node tests/permissions.mjs --http
GHOST_TEST_RESOURCES=dist/GHOST.app/Contents/Resources node tests/audit_mcp.mjs
node tests/mcp_budget.mjs
node tests/write_gate.mjs
node tests/audit_proof_mcp.mjs
python3 tests/codex.py
python3 tests/legacy.py
```

Use GHOST_BASELINE_SCHEMAS to point audit_mcp.mjs to the detached baseline’s annotation-enabled discovery JSON for exact compatibility checking. [Machine-readable matrix](../dist/v81/tool-coverage.json) · [Discovery schemas](../dist/tool-schemas-with-writes.json)

## Live ChatGPT gate

This host lacked a tunnel-client on PATH and an available tunnel ID and control-plane runtime key in the task environment. Workspace eligibility and tunnel association were unverified. An SDK or Codex success cannot establish a ChatGPT account-side call. No external endpoint was created.

1. A workspace administrator must permit custom MCP plugins for the intended ChatGPT web workspace. The Platform tunnel administrator needs Tunnels **Read + Manage** to create or associate a tunnel with that workspace and its owning organization.
2. Provide a restricted runtime key with Tunnels **Read + Use** to the tunnel process through the local secret mechanism. The operator selecting the tunnel in ChatGPT also needs **Read + Use**. Keep literal credentials out of command history and audit reports.
3. Install the official tunnel client where it can launch the bundled local GhostMCP. Configure the documented stdio profile, run its doctor and confirm active polling. Keep the client running. If workspace policy requires OAuth at the MCP server, this build has no OAuth provider. Its loopback bearer is a separate local credential.
4. On ChatGPT web open Plugins, use the plus button, choose Add custom MCP server, select Tunnel, choose the associated tunnel and workspace-approved authentication, create the private plugin and install it.
5. Approve one disposable fixture locally. Select the plugin in a chat and request ghost_list_projects and ghost_get_cfg. Verify the successful tool calls in Ghost's request audit. Revoke the fixture and verify the next call is denied.

[OpenAI tunnel roles and private connection](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [OpenAI custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [MCP transports and backward compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports) · [Local launch profiles](MCP_SETUP.md)

## HTTP framing measurements

Fifteen authenticated framing assertions covered malformed JSON, unknown methods, invalid parameters and protocol versions, header/body revision disagreement, Host/Origin rejection, unsupported session methods, request-size edges, concurrent distinct requests reusing an ID and client recovery. A 65,536-byte valid request succeeded, while 65,537 bytes returned HTTP 413. Two concurrent calls carrying the same numeric request ID received independent success and private-project denial results. The measured 110-byte logical object became a 300-byte SDK tool result and a 358-byte SSE response body. The 1,500,000-byte ceiling applies before SDK envelope duplication and escaping. Connection setup and delivery logs do not establish that every upstream client enforces the same limits. [Framing checks](../tests/audit_framing.mjs) · [Observed results](../dist/v81/http-framing.log)
