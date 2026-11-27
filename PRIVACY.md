# Privacy and offline work

GHOST processes selected files locally. Analysis has no telemetry or automatic upload path. Original files are opened for reading. Saving writes a content-addressed snapshot to a local SQLite registry, normally under Library/Application Support/GHOST. Each new snapshot records the SHA-256 of its original bytes.

## Private workspace

Use a separate GHOST_STORE directory to isolate a workspace. Save creates a private project. Selecting Approve for MCP or granting a saved project is a separate sharing action. Local file opening and private saves remain available with MCP offline.

In GHOST Settings, turn on **Private offline mode**. This stops the app-managed server and updates the shared registry gate. New servers using that registry refuse to start. Connected servers reject new project requests and recheck the gate before returning results already in progress. Emergency disconnect also clears the enable flag. Turning offline mode off leaves the prior project grants in the registry, so review them before connecting again.

~~~sh
dist/ghost-project offline
dist/ghost-project privacy
dist/ghost-project verify PROJECT_ID
dist/ghost-project audit > ghost-mcp-audit.json
~~~

The activity viewer filters by tool or project and exports the latest 2,048 recorded events. Each event carries the time, tool or resource name, project IDs where present, and outcome. Tokens, raw arguments, bytes and tool results are omitted. Transport rejections that never reach a tool handler and tool discovery are outside this log.

Remote MCP clients receive results outside this Mac. Revocation prevents future access through the server. Data already delivered remains subject to the receiving client’s policies. The audit records stay in this workspace until explicitly exported.

## Verified network denial

The Lua launcher uses Node permissions with network, filesystem writes, child processes and worker creation unavailable to the parser. The launcher grants read access to its installed runtime and the selected input. The offline regression confirms that a TCP probe in this permission profile fails with ERR_ACCESS_DENIED while the real parser succeeds. Dashed input uses a pre-opened stdin stream. GhostCore has no network code. The Node permission check covers the Lua process. The user’s browser, connected clients and other installed tools have separate network permissions.

Evidence and investigations have an independent sharing flag in addition to project approval. Editing a shared research record returns it to private. Authorized clients see only currently shared evidence links. The Atlas index excludes projects without a live grant and omits entries from older report revisions. JavaScript and Wasm parsers use the network-denied source helper. [Research storage and sharing](EVIDENCE.md)

## Knowledge indexing and local exports

Only locally approved native projects can be indexed. Revocation removes indexed rows from query results immediately, as does a report revision change. Existing index rows are held in the local registry until refreshed or the project is removed. When an authorized remote client requests an indexed result, the response can leave the Mac. For an exportable local record, GhostBridge emits annotation JSON on stdout. Treat the exported file as private workspace data and review it before sharing.
