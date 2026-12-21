# Connect GhostMCP

For the 9.0 transport results, packaged launcher and the remaining private ChatGPT connection steps, see [MCP verification](MCP_VERIFICATION_REPORT.md).

## GHOST 9.2: Compact profile (recommended for agents)

Start GhostMCP with `--profile compact` to expose eight compound tools (`ghost_overview`, `ghost_analyze`, `ghost_search`, `ghost_trace`, `ghost_compare`, `ghost_evidence`, `ghost_resume`, `ghost_batch`) instead of the full catalog:

~~~sh
codex mcp add ghost -- /path/to/GHOST/dist/GHOST.app/Contents/Resources/GhostMCP --profile compact
claude mcp add ghost -- /path/to/GHOST/dist/GHOST.app/Contents/Resources/GhostMCP --profile compact
scripts/install-skill.sh codex          # or: claude-code
~~~

Without `--profile`, the server uses the default stored in GHOST.app → Efficiency (initially `full`, the 88 legacy read tools plus the compound tools). [Profiles](MCP_COMPACT_PROFILE.md) · [Compound tools](MCP_COMPOUND_TOOLS.md) · [Codex usage](CODEX_OPTIMIZATION.md) · [Cache](CACHE_ARCHITECTURE.md)

## GHOST 9.0

From a development checkout use dist/GHOST.app/Contents/Resources/GhostMCP (as an absolute path in client configuration). Inside an installed copy use its Contents/Resources/GhostMCP launcher. The archive includes an example Codex configuration for the verified bundle. For one paginated function investigation call, append --function-context after the launcher in your client configuration. Discovery then includes ghost_get_function_context.

**Settings → Review legacy grants…** pauses historical grants with unknown origin at migration. Review them locally and explicitly keep individual entries before offering their projects to a connected client. Separate sharing decisions apply to evidence and investigations. [Grant review](LEGACY_GRANT_REVIEW.md) · [Function context tool](FUNCTION_CONTEXT.md)

## Approve a project

Open a binary in GHOST and click **Approve for MCP**, or run the following from the checkout. This authorizes a fixed snapshot for clients in the local GHOST registry. Run the command again after rebuilding a binary to create another snapshot.

~~~sh
dist/ghost-project approve fixtures/branches-arm64
dist/ghost-project list
~~~

Copy the resulting 64-character ID. To withdraw access while retaining the project locally, run `dist/ghost-project revoke ID`. The **Emergency disconnect** control stops the app-managed HTTP process and disables analysis tools and project resources across the same registry. Re-enable access in Settings or run `dist/ghost-project enable`. Stdio processes are managed by their clients.

## Codex

The generated configuration is [dist/codex.toml](../dist/codex.toml). This installation's local command is shown below. Run the add command once, then start a new Codex session.

~~~sh
codex mcp add ghost -- /path/to/GHOST/dist/GhostMCP
codex mcp get ghost
~~~

Use **ghost_list_projects**, choose the fixture ID, then call **ghost_list_functions** and **ghost_get_cfg**. To remove this client registration:

~~~sh
codex mcp remove ghost
~~~

The included Codex discovery test uses a temporary CODEX_HOME and the installed app-server. It requires no model invocation. The test does not install a user-wide registration. After moving the checkout, run the build again and register the new launcher path. [Codex MCP documentation](https://developers.openai.com/codex/mcp)

The installed app can be registered instead. Run the following with the bundle placed at the shown path.

~~~sh
codex mcp add ghost -- /Applications/GHOST.app/Contents/Resources/GhostMCP
~~~

## Lua and offline mode

The same endpoint advertises 88 read-only tools. Save a .lua or .luac with mode lua. Approve it explicitly, then use ghost_lua_get_info, ghost_lua_list_functions and the corresponding source or bytecode tools. Correlation requires approval of both snapshots.

Private offline mode blocks both transports in its selected workspace. The MCP Activity panel shows local request names, project IDs and outcomes and exports JSON. Remote clients can receive approved results outside the Mac. [Privacy behavior](PRIVACY.md)

## ChatGPT over a private tunnel

1. Ask the ChatGPT workspace admin to enable custom MCP servers for the intended user. The Platform organization must be associated with that workspace. Creating a tunnel requires **Tunnels Read + Manage**. Using it requires **Tunnels Read + Use**. Obtain the tunnel ID and a suitably scoped runtime API key in Platform tunnel settings.
2. Install the official tunnel-client on the Mac that has access to the approved GHOST registry. Use the version linked from Platform settings or the official release page. [OpenAI tunnel-client releases](https://github.com/openai/tunnel-client/releases/latest)
3. Supply the runtime credential to the tunnel process in **CONTROL_PLANE_API_KEY** using your normal secret manager. Run the following with the provisioned ID in **TUNNEL_ID**. This local-stdio profile launches GhostMCP directly. Keep the tunnel client running during discovery and use.

~~~sh
tunnel-client init --sample sample_mcp_stdio_local --profile ghost \
  --tunnel-id "$TUNNEL_ID" \
  --mcp-command "/path/to/GHOST/dist/GHOST.app/Contents/Resources/GhostMCP"
tunnel-client doctor --profile ghost --explain
tunnel-client run --profile ghost
~~~

4. In ChatGPT Plugins, select **+ → Add custom MCP server**. Select **Tunnel** as the connection, then select or paste the ID. For a personal, access-limited stdio profile, select the available no-application-auth option if workspace policy permits it. Restrict who may use the plugin. Every admitted client can inspect the projects approved in that registry.
5. Review discovery and the workspace authorization prompt, then create the private plugin. Ask ChatGPT to list approved projects, find **_tally**, retrieve its graph and explain the loop using instruction addresses. If an account requires OAuth, this build needs an independently managed authorization gateway before it can serve that account.

The tunnel makes an outbound connection and works while GHOST.app is closed. Platform tunnel credentials authenticate the tunnel client. Ghost's project grants control the data exposed through it. Workspace availability and permissions are account-specific. The verified local alternative is Codex or an SDK client over stdio. The private ChatGPT plugin is created in the account's UI. [Secure MCP Tunnel guide](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [Add a custom MCP server](https://developers.openai.com/api/docs/guides/custom-mcp-server)

### Check a connected client

1. Approve the shipped compiler example with `dist/ghost-project approve fixtures/joins-arm64.o`. This prints the project ID.
2. Ask the connected client to locate that ID with `ghost_list_projects`, search for `_choose` using `ghost_search_functions`, then pass its start address to `ghost_get_ssa` and `ghost_decompile`. Ask for both incoming values of the phi and the instruction addresses that define them. The expected low-word result is the second input plus 7 or 19.
3. Revoke the project locally. A fresh `ghost_get_ir` request for the same ID should return an access error. Approval, revocation, enabling writes and attaching a dSYM are local decisions.
4. An empty approved-project list means discovery worked but the server's registry has no visible project. Check the launching user's registry or the explicit GHOST_STORE. For “legacy” semantic results, save the original bytes again using the default budget. An account missing the Tunnel option needs the appropriate workspace access. The SDK and Codex checks exercise these workflows locally.

## Streamable HTTP

In GHOST Settings, enable MCP, choose HTTP, enter a bearer credential of at least 32 characters and start the server. The default endpoint is **http://127.0.0.1:47831/mcp**. The Keychain buttons explicitly save and retrieve the credential. For headless operation, supply **GHOST_TOKEN** from a secret manager and start:

~~~sh
/path/to/GHOST/dist/GhostMCP --http
~~~

Configure an HTTP MCP client to send an Authorization header with the Bearer scheme. Use GHOST_PORT to select another loopback port. Use GHOST_REQUESTS_PER_MINUTE for a tool/resource call budget between 1 and 10,000. The default is 600. Set GHOST_WRITES=1 at startup only for clients authorized to change project annotations. Stop the headless process to rotate its token. A tunnel using the documented stdio profile avoids a second credential at the local HTTP hop.

Tool schemas come from live discovery. [Read-only schemas](../dist/tool-schemas.json) · [Annotation-enabled schemas](../dist/tool-schemas-with-writes.json) · [MCP transport specification](https://modelcontextprotocol.io/specification/latest/basic/transports)

## Research tools and connection verification

The connection test also covers the eight new read-only tools. Use ghost_get_engine_capabilities to check supported ISA and language coverage. Approve a Python or JVM snapshot and query the existing language tools. For indexed relationships run \`dist/ghost-project knowledge-index ID\` locally, then use ghost_knowledge_query and ghost_knowledge_get_relationships. Revoking the project immediately removes those results.

A small function investigation can start with ghost_analyze_function_behavior and move to ghost_get_dependency_graph or a directional ghost_trace_dataflow call. Save investigations and set record sharing locally before calling ghost_list_evidence or ghost_get_investigation_report. Atlas requires explicit local indexing of an approved project. Runtime and debugger sessions are local or unfinished and have no MCP tools.

### Current live verification blocker

The local host had no tunnel-client on PATH, TUNNEL_ID or CONTROL_PLANE_API_KEY configured for this task. This check did not inspect saved account credentials or prove anything about eligibility. The release passed SDK discovery and calls over stdio and authenticated loopback HTTP, unauthorized requests, legacy initialization, and a real Codex tool call. The remaining blocker is an authorized tunnel and private plugin in the intended account.

1. The workspace operator must select the ChatGPT workspace and corresponding Platform organization. Enable custom MCP servers for the user. Create or select a tunnel associated with **both** contexts. The provisioning operator needs **Tunnels Read + Manage**.
2. Provide a scoped **Tunnels Read + Use** runtime key to the locally authorized tunnel service through secure secret input. The user selecting the tunnel in ChatGPT also needs **Read + Use**.
3. Install the official tunnel client, configure the **stdio** launch profile above for the local checkout or packaged GhostMCP launcher, run doctor, and confirm active polling. The host needs outbound HTTPS to the documented OpenAI endpoint.
4. In that ChatGPT workspace, select **Plugins → + → Add custom MCP server → Tunnel**, choose the associated tunnel and the authentication allowed by workspace policy, then create and install the private plugin.
5. Approve only the local fixture snapshot and ask ChatGPT to call ghost_list_projects, ghost_search_functions and ghost_get_cfg. Verify the call in Ghost's request audit. Revoke the fixture and check the same project now returns an access error.

[OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) · [Custom MCP servers](https://developers.openai.com/api/docs/guides/custom-mcp-server) · [MCP transports](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
