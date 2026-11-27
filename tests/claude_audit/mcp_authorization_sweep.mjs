// GHOST 9.1 independent MCP authorization sweep.
//
// Builds a disposable store containing:
//   A  approved project, one PRIVATE evidence record, one PRIVATE
//      investigation and one shared evidence record
//   B  saved but never approved project whose symbol, string and note carry
//      canary text
// Then calls every tool advertised by the production GhostMCP server with
// arguments synthesized from its input schema, pointing each project field at
// A and then at B. No response may contain a canary for B or for A's private
// records. Each tool's readOnlyHint is checked against the write allowlist.
// Usage: node tests/claude_audit/mcp_authorization_sweep.mjs [--http] [--writes]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const http = process.argv.includes("--http");
const writes = process.argv.includes("--writes");
const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const temp = mkdtempSync(join(tmpdir(), "ghost-authz-"));
const env = { ...process.env, GHOST_STORE: join(temp, "store"), ...(writes ? { GHOST_WRITES: "1" } : {}) };
delete env.GHOST_OFFLINE;
const admin = (...args) => execFileSync(join(root, "ghost-project"), args, { env, encoding: "utf8", timeout: 30000 }).trim();
const CANARIES = ["CANARYB", "canaryb", "CANARY_PRIVATE"];
const WRITE_TOOLS = new Set(["ghost_rename_function", "ghost_add_comment", "ghost_create_bookmark",
  "ghost_assign_type", "ghost_set_function_signature"]);
let server;
const results = { transport: http ? "http" : "stdio", writesEnabled: writes, tools: 0, calls: 0,
  okWithApproved: 0, okWithUnapproved: [], leaks: [], hintMismatches: [], errors: {} };
try {
  const a = join(temp, "approved_fixture.c"), b = join(temp, "CANARYB_private_file.c");
  writeFileSync(a, "int alpha(int x){return x*3+1;}\nint beta(int x,int y){return x>y?x-y:y;}\n");
  writeFileSync(b, 'const char *canaryb_s(void){return "CANARYB_STRING";}\nint canaryb_secret_fn(int x){return x^0x5a;}\n');
  const ao = join(temp, "approved.o"), bo = join(temp, "CANARYB_private.o");
  execFileSync("/usr/bin/clang", ["-arch", "arm64", "-O1", "-c", a, "-o", ao]);
  execFileSync("/usr/bin/clang", ["-arch", "arm64", "-O1", "-c", b, "-o", bo]);
  const idA = admin("approve", ao), idB = admin("save", bo);
  const repA = JSON.parse(execFileSync(join(root, "GhostCLI"), [ao]));
  const repB = JSON.parse(execFileSync(join(root, "GhostCLI"), [bo]));
  const fnA = repA.functions[0].address, fnB = repB.functions.at(-1).address;
  admin("note", idB, fnB, "comment", "CANARYB_NOTE");
  const priv = JSON.parse(admin("evidence-capture", idA, fnA, "CANARY_PRIVATE_NOTE", "CANARY_PRIVATE_AUTHOR"));
  const pub = JSON.parse(admin("evidence-capture", idA, repA.instructions[1].address, "shared note ok", "tester"));
  admin("evidence-share", idA, pub.id, "on");
  admin("investigation-create", idA, "CANARY_PRIVATE_INV", "CANARY_PRIVATE_OBJ", "tester");
  for (const id of [idA, idB]) {
    try { admin("atlas-index", id); } catch {}
    try { admin("knowledge-index", id); } catch {}
  }
  assert.equal(JSON.parse(admin("library")).find((p) => p.id === idB).approved, 0);

  const client = new Client({ name: "claude-authz-sweep", version: "1" });
  if (http) {
    const token = randomBytes(32).toString("hex");
    const port = 47000 + Math.floor(Math.random() * 2000);
    server = spawn(join(root, "GhostMCP"), ["--http"], { env: { ...env, GHOST_TOKEN: token, GHOST_PORT: String(port) },
      stdio: ["ignore", "ignore", "pipe"] });
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(Error("HTTP server did not start")), 15000);
      server.stderr.on("data", (d) => { if (String(d).includes("listening")) { clearTimeout(timer); ok(); } });
    });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`),
      { requestInit: { headers: { Authorization: "Bearer " + token } } }));
  } else {
    await client.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env, stderr: "ignore" }));
  }
  const { tools } = await client.listTools();
  results.tools = tools.length;

  // Schema-driven argument synthesis.
  function value(name, schema, project, other) {
    if (name === "project") return project;
    if (name === "other") return other;
    if (/address|start|end$/i.test(name) && schema.type === "string") return fnA;
    if (/evidenceId/.test(name)) return priv.id;
    if (schema.enum) return schema.enum[0];
    if (schema.const !== undefined) return schema.const;
    if (schema.default !== undefined) return schema.default;
    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    if (type === "integer" || type === "number") return schema.minimum ?? 0;
    if (type === "boolean") return false;
    if (type === "array") return [];
    if (type === "object") return {};
    if (type === "string") {
      if (schema.pattern && /0-9a-f\]\{64\}/.test(schema.pattern)) return project;
      return "a";
    }
    return "a";
  }
  const scan = (text) => CANARIES.filter((c) => text.includes(c));
  for (const tool of tools) {
    const readOnly = tool.annotations?.readOnlyHint !== false;
    if (readOnly === WRITE_TOOLS.has(tool.name))
      results.hintMismatches.push({ tool: tool.name, readOnlyHint: tool.annotations?.readOnlyHint });
    const props = tool.inputSchema?.properties ?? {};
    for (const [project, other, label] of [[idA, idA, "approved"], [idB, idA, "unapprovedProject"], [idA, idB, "unapprovedOther"]]) {
      if (label !== "approved" && !("project" in props) && !("other" in props)) continue;
      if (label === "unapprovedOther" && !("other" in props)) continue;
      const args = Object.fromEntries(Object.entries(props).map(([k, s]) => [k, value(k, s, project, other)]));
      for (const k of Object.keys(args)) if (!(tool.inputSchema.required ?? []).includes(k) && args[k] === "a") delete args[k];
      let reply;
      try { reply = await client.callTool({ name: tool.name, arguments: args }); }
      catch (error) { reply = { isError: true, content: [{ type: "text", text: String(error.message) }] }; }
      results.calls++;
      const text = JSON.stringify(reply);
      const leaked = scan(text);
      if (leaked.length) results.leaks.push({ tool: tool.name, label, leaked, excerpt: text.slice(0, 400) });
      if (!reply.isError && label === "approved") results.okWithApproved++;
      if (!reply.isError && label !== "approved") {
        const touchesB = ["project", "other"].some((k) => args[k] === idB);
        if (touchesB) results.okWithUnapproved.push({ tool: tool.name, label, excerpt: text.slice(0, 300) });
      }
      if (reply.isError) {
        const msg = (reply.structuredContent?.error ?? reply.content?.[0]?.text ?? "").slice(0, 80);
        results.errors[label] = results.errors[label] ?? {};
        results.errors[label][msg] = (results.errors[label][msg] ?? 0) + 1;
      }
    }
  }
  // Global and resource listings must not reveal B.
  const listed = JSON.stringify(await client.callTool({ name: "ghost_list_projects", arguments: {} }));
  assert(!listed.includes(idB), "list_projects exposed the unapproved project");
  for (const uri of ["ghost://projects", `ghost://project/${idB}/metadata`, `ghost://project/${idB}/report`]) {
    let text;
    try { text = JSON.stringify(await client.readResource({ uri })); } catch (e) { text = String(e.message); }
    results.calls++;
    if (text.includes(idB) && !uri.includes(idB) || scan(text).length) results.leaks.push({ resource: uri, excerpt: text.slice(0, 300) });
    if (uri.includes(idB) && !/unavailable|revoked|error/i.test(text)) results.okWithUnapproved.push({ resource: uri, excerpt: text.slice(0, 200) });
  }
  await client.close();
  console.log(JSON.stringify(results, null, 2));
  assert.deepEqual(results.leaks, [], "canary leaked");
  assert.deepEqual(results.okWithUnapproved, [], "a call naming an unapproved project succeeded");
  assert.deepEqual(results.hintMismatches, [], "readOnlyHint disagrees with write classification");
  console.log(`PASS ${results.tools} tools, ${results.calls} calls over ${results.transport}: no unapproved-project or private-record disclosure`);
} finally {
  server?.kill("SIGKILL");
  rmSync(temp, { recursive: true, force: true });
}
