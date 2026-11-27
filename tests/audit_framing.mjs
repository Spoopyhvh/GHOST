// Ordinary local HTTP transport failures and recovery on a disposable registry.
import assert from "node:assert/strict";
import { request } from "node:http";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { PROTOCOL_VERSION_META_KEY } from "@modelcontextprotocol/server";

export async function auditFraming(endpoint, token, approved, privateProject) {
  const cases = [];
  const headers = {
    Authorization: "Bearer " + token,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  };

  // The TCP destination stays fixed at the listener even when testing Host.
  function send(method, body, changes = {}) {
    return new Promise((done, fail) => {
      const req = request(endpoint, { method, headers: { ...headers, ...changes },
        signal: AbortSignal.timeout(5000) }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", fail);
        res.on("end", () => {
          try {
            const raw = Buffer.concat(chunks);
            const text = raw.toString("utf8");
            // The SDK can reply with a regular JSON document or one SSE event.
            const data = text.startsWith("event:")
              ? text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) : text;
            done({ status: res.statusCode, bytes: raw.length, message: data ? JSON.parse(data) : null });
          } catch (error) { fail(error); }
        });
      });
      req.on("error", fail);
      req.end(body);
    });
  }

  const rpc = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params });
  const list = rpc(51, "tools/list");
  async function probe(name, method, body, changes = {}) {
    const response = await send(method, typeof body === "string" ? body : JSON.stringify(body), changes);
    const error = response.message?.error;
    const record = { name, http: response.status, code: error?.code ?? null,
      id: response.message?.id ?? null, bodyBytes: response.bytes };
    cases.push(record);
    return { record, response };
  }

  const expected = new Map([
    ["malformed-json", [400, -32700, null]],
    ["unknown-method", [200, -32601, 52]],
    ["invalid-rpc-params", [400, -32600, 53]],
    ["invalid-tool-params", [200, null, 54]],
    ["invalid-revision", [400, -32000, null]],
    ["mismatched-revision", [400, -32602, 51]],
    ["foreign-origin", [403, -32000, null]],
    ["foreign-host", [403, -32000, null]],
    ["unknown-session-get", [405, -32000, null]],
    ["unknown-session-delete", [405, -32000, null]],
    ["exact-request-limit", [200, null, 51]],
    ["over-request-limit", [413, -32000, null]],
  ]);
  await probe("malformed-json", "POST", "{");
  await probe("unknown-method", "POST", rpc(52, "audit/noSuchMethod"));
  await probe("invalid-rpc-params", "POST", rpc(53, "tools/call", false));
  const badTool = await probe("invalid-tool-params", "POST", rpc(54, "tools/call", {
    name: "ghost_get_function", arguments: { project: approved, address: 12 },
  }));
  assert.equal(badTool.response.message.result.isError, true);
  await probe("invalid-revision", "POST", list, { "MCP-Protocol-Version": "1900-01-01" });
  await probe("mismatched-revision", "POST", {
    ...list, params: { _meta: { [PROTOCOL_VERSION_META_KEY]: "2026-07-28" } },
  }, { "MCP-Protocol-Version": "2025-11-25" });
  await probe("foreign-origin", "POST", list, { Origin: "https://ghost-audit.invalid" });
  await probe("foreign-host", "POST", list, { Host: "ghost-audit.invalid" });
  const bogusSession = { "Mcp-Session-Id": "ghost-audit-unused", "MCP-Protocol-Version": "2025-11-25" };
  await probe("unknown-session-get", "GET", undefined, bogusSession);
  await probe("unknown-session-delete", "DELETE", undefined, bogusSession);
  const padded = JSON.stringify(list).padEnd(65536, " ");
  await probe("exact-request-limit", "POST", padded);
  await probe("over-request-limit", "POST", padded + " ");
  for (const { name, http, code, id } of cases) {
    assert.deepEqual([http, code, id], expected.get(name), name);
  }

  const [first, second] = await Promise.all([
    probe("recover-after-errors", "POST", rpc(55, "tools/call", {
      name: "ghost_get_status", arguments: {},
    })),
    probe("same-id-independent-request", "POST", rpc(55, "tools/call", {
      name: "ghost_open_project", arguments: { project: privateProject },
    })),
  ]);
  assert.equal(first.response.message.result.structuredContent.data.engine, "GhostCore");
  assert.equal(second.response.message.result.isError, true);
  assert.match(second.response.message.result.structuredContent.error, /access revoked/i);

  const client = new Client({ name: "framing-independent-sdk", version: "1" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: "Bearer " + token } },
  });
  try {
    await client.connect(transport);
    const reply = await client.callTool({ name: "ghost_get_status", arguments: {} });
    assert.equal(reply.structuredContent.data.engine, "GhostCore");
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    const logical = Buffer.byteLength(reply.content[0].text);
    const payload = Buffer.byteLength(JSON.stringify(reply));
    assert(payload > logical && first.record.bodyBytes > payload);
    cases.push({ name: "sdk-recovery", pass: true, logicalResultBytes: logical,
      sdkToolResultBytes: payload, httpBodyBytes: first.record.bodyBytes });
  } finally {
    await client.close();
  }
  console.log(JSON.stringify({ cases }, null, 2));
  return cases;
}
