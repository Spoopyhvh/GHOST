import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const bin = resolve(process.argv[2] ?? "dist");
const root = mkdtempSync(join(tmpdir(), "ghost-static-language-"));
const env = { ...process.env, GHOST_STORE: root };
const admin = (...args) =>
  execFileSync(join(bin, "ghost-project"), args, { env, encoding: "utf8", timeout: 15000 }).trim();
const client = new Client({ name: "ghost-static-language-verification", version: "1" });
const transport = new StdioClientTransport({ command: join(bin, "GhostMCP"), env });
async function call(suffix, args, allowed = true) {
  const response = await client.callTool({ name: "ghost_language_" + suffix, arguments: args });
  assert.equal(Boolean(response.isError), !allowed, JSON.stringify(response));
  return response.structuredContent?.data;
}
try {
  await client.connect(transport);
  for (const [name, fixture, version, method, mnemonic] of [
    ["python", "fixtures/python/scope311.pyc", "3.11", "inner", "LOAD_FAST"],
    ["jvm", "fixtures/jvm/scope17.class", "17", "guarded", "idiv"],
  ]) {
    const original = readFileSync(fixture);
    const cli = JSON.parse(execFileSync(join(bin, "GhostCLI"), [fixture, name], { env, encoding: "utf8", timeout: 15000 }));
    assert.equal(cli.language.info.kind, name);
    const project = admin("save", fixture, name);
    await call("get_info", { project }, false);
    admin("grant", project);
    const info = await call("get_info", { project });
    assert.equal(info.info.kind, name);
    assert.equal(info.info.version, version);
    assert(info.diagnostics.items.every((item) => item && typeof item === "object"));
    const functions = await call("list_functions", { project });
    const selected = functions.items.find((row) => row.name === method);
    assert(selected, name + " missing " + method);
    const records = await call("get_records", { project, view: "instructions", functionId: selected.id });
    const instruction = records.items.find((row) => row.mnemonic === mnemonic);
    assert(instruction, name + " missing " + mnemonic);
    assert(Number.isInteger(instruction.offset));
    assert(Number.isInteger(instruction.fileOffset));
    const control = await call("get_records", { project, view: "control-flow", functionId: selected.id, limit: 1 });
    assert.equal(control.items.length, 1);
    assert.equal(control.next, 1);
    admin("revoke", project);
    await call("get_info", { project }, false);
    assert.deepEqual(readFileSync(fixture), original);
  }
  console.log("GhostPython and GhostJVM CLI, MCP paging, project approval and live revocation passed");
} finally {
  await client.close();
  rmSync(root, { recursive: true, force: true });
}
