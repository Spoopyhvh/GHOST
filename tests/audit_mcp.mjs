import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const folder = mkdtempSync(join(tmpdir(), "ghost-contract-audit-"));
const executable = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const env = { ...process.env, GHOST_STORE: folder, GHOST_WRITES: "1" };
const invoke = (...args) => execFileSync(join(executable, "ghost-project"), args, { env, encoding: "utf8" }).trim();
const client = new Client({ name: "ghost-contract-audit", version: "1" });
const rows = [];
try {
  const project = invoke("save", "fixtures/joins-arm64.o");
  invoke("grant", project);
  invoke("knowledge-index", project);
  invoke("revoke", project);
  const values = { project, other: project, address: "0x0", otherAddress: "0x0", end: "0x4",
    query: "review", length: 1, text: "review", node: "f0", prefix: "review", leftCarriers: [], rightCarriers: [],
    anchor: { kind: "definition", id: "v0" }, evidenceId: randomUUID(), investigationId: randomUUID(),
    functionId: "f0", variable: "w0", declaration: "unsigned audit(void)",
    // 9.2 compound tools
    targets: ["0x0"], target: "0x0", refs: ["fn:0x0"], ops: [{ tool: "overview", args: {} }] };
  await client.connect(new StdioClientTransport({ command: join(executable, "GhostMCP"), env }));
  const { tools } = await client.listTools();
  if (process.env.GHOST_BASELINE_SCHEMAS) {
    const reference = JSON.parse(readFileSync(process.env.GHOST_BASELINE_SCHEMAS));
    // 9.2 adds compound tools; every earlier tool keeps its exact schema.
    const added = new Set(JSON.parse(readFileSync("tests/efficiency/tool-catalog.json", "utf8")).compound);
    assert.deepEqual(tools.filter((t) => !added.has(t.name)), reference);
  }
  const catalog = JSON.parse(readFileSync("tests/efficiency/tool-catalog.json", "utf8"));
  assert.deepEqual(tools.map((t) => t.name).sort(), [...catalog.read, ...catalog.writes, ...catalog.compound].sort());
  assert.equal(tools.length, 101);
  assert.equal(tools.filter((t) => t.annotations.readOnlyHint).length, 96);
  const call = async (name, args) => {
    try {
      const reply = await client.callTool({ name, arguments: args });
      assert(reply.isError, name);
      return reply.structuredContent?.error ?? reply.content[0].text;
    } catch (error) {
      if (error.code === -32602) return error.message;
      throw error;
    }
  };
  for (const t of tools) {
    const schema = t.inputSchema;
    assert.equal(schema.additionalProperties, false, t.name);
    const invalid = await call(t.name, { unexpectedAuditArgument: 1 });
    assert.match(invalid, /valid|recogniz|expected|propert|argument/i, t.name);
    const row = { name: t.name, readOnly: t.annotations.readOnlyHint, rejectedInvalid: true };
    if (schema.required?.includes("project")) {
      const args = Object.fromEntries(schema.required.map((key) => {
        const value = values[key] ?? schema.properties[key].enum?.[0];
        assert.notEqual(value, undefined, key + " required by " + t.name);
        return [key, value];
      }));
      const rejected = await call(t.name, args);
      assert.match(rejected, /project.*(approv|access|revok)|access.*project|current approved snapshot/i, t.name + " " + rejected);
      row.privateProjectDenied = true;
    }
    rows.push(row);
  }
  console.log(JSON.stringify({ discovered: rows.length, privateProjectChecks: rows.filter((r) => r.privateProjectDenied).length, rows }, null, 2));
} finally {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
}
