# MCP verification

The 8.1 SDK client discovered 88 default tools. Enabling annotation writes added five. A deep comparison against discovery on the detached 8.0 server found identical names, inputs, outputs and annotations. Every tool received a real successful request over stdio and authenticated loopback Streamable HTTP. Every tool rejected an unexpected property. All 83 tools whose schema requires a project rejected a valid request after local revocation. Named methods, per-method results and transport logs are joined in the [tool coverage matrix](dist/v81/tool-coverage.json).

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

Use GHOST_BASELINE_SCHEMAS to point audit_mcp.mjs to the detached baseline’s annotation-enabled discovery JSON for exact compatibility checking. [Machine-readable matrix](dist/v81/tool-coverage.json) · [Discovery schemas](dist/tool-schemas-with-writes.json)

## Live ChatGPT gate

This host lacked a tunnel-client on PATH and an available tunnel ID and control-plane runtime key in the task environment. Workspace eligibility and tunnel association were unverified. An SDK or Codex success cannot establish a ChatGPT account-side call. No external endpoint was created.

1. A workspace administrator must permit custom MCP plugins for the intended ChatGPT web workspace. The Platform tunnel administrator needs Tunnels **Read + Manage** to create or associate a tunnel with that workspace and its owning organization.
2. Provide a restricted runtime key with Tunnels **Read + Use** to the tunnel process through the local secret mechanism. The operator selecting the tunnel in ChatGPT also needs **Read + Use**. Keep literal credentials out of command history and audit reports.
3. Install the official tunnel client where it can launch the bundled local GhostMCP. Configure the documented stdio profile, run its doctor and confirm active polling. Keep the client running. If workspace policy requires OAuth at the MCP server, this build has no OAuth provider. Its loopback bearer is a separate local credential.
4. On ChatGPT web open Plugins, use the plus button, choose Add custom MCP server, select Tunnel, choose the associated tunnel and workspace-approved authentication, create the private plugin and install it.
5. Approve one disposable fixture locally. Select the plugin in a chat and request ghost_list_projects and ghost_get_cfg. Verify the successful tool calls in Ghost's request audit. Revoke the fixture and verify the next call is denied.

[OpenAI tunnel roles and private connection](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [OpenAI custom MCP setup](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [MCP transports and backward compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports) · [Local launch profiles](MCP_SETUP.md)

## HTTP framing measurements

Fifteen authenticated framing assertions covered malformed JSON, unknown methods, invalid parameters and protocol versions, header/body revision disagreement, Host/Origin rejection, unsupported session methods, request-size edges, concurrent distinct requests reusing an ID and client recovery. A 65,536-byte valid request succeeded, while 65,537 bytes returned HTTP 413. Two concurrent calls carrying the same numeric request ID received independent success and private-project denial results. The measured 110-byte logical object became a 300-byte SDK tool result and a 358-byte SSE response body. The 1,500,000-byte ceiling applies before SDK envelope duplication and escaping. Connection setup and delivery logs do not establish that every upstream client enforces the same limits. [Framing checks](tests/audit_framing.mjs) · [Observed results](dist/v81/http-framing.log)
