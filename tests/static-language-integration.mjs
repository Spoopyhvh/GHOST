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
    const methodWithHandlers = cli.language.functions.find(
      fn => fn.name === (name === "python" ? "resilient" : "guarded"),
    );
    const views = [["exception-handlers", methodWithHandlers.exceptions]];
    if (name === "jvm") views.push(
      ["local-variables", methodWithHandlers.locals],
      ["source-lines", methodWithHandlers.sourceLines],
    );
    for (const [view, expected] of views) {
      assert(expected.length > 1, name + " fixture requires at least two rows for " + view);
      const args = { project, view, functionId: methodWithHandlers.id, limit: 1 };
      const first = await call("get_records", args);
      assert.deepEqual(first.items, expected.slice(0, 1));
      assert.equal(first.total, expected.length);
      assert.equal(first.next, 1);
      const last = await call("get_records", { ...args, offset: expected.length - 1 });
      assert.deepEqual(last.items, expected.slice(-1));
      assert.equal(last.next, null);
    }
    if (name === "jvm") {
      const fields = await call("get_records", { project, view: "fields", limit: 1 });
      assert.deepEqual(fields.items, cli.language.fields.slice(0, 1));
      assert.equal(fields.total, cli.language.fields.length);
      assert.equal(fields.items[0].name, "TAG");
      assert.equal(fields.items[0].constantValue.value, "283686952306183");
    }
    await call("get_records", { project, view: "exception-handlers" }, false);
    if (name === "python")
      await call("get_records", { project, view: "local-variables", functionId: selected.id }, false);
    admin("revoke", project);
    await call("get_info", { project }, false);
    assert.deepEqual(readFileSync(fixture), original);
  }
  const reading = admin("approve", "fixtures/jvm/Reading.class", "jvm");
  assert.equal((await call("get_info", { project: reading })).info.version, "21");
  const components = await call("get_records", { project: reading, view: "record-components", offset: 1, limit: 1 });
  assert.equal(components.total, 3);
  assert.equal(components.next, 2);
  assert.equal(components.items[0].name, "labels");
  assert.equal(components.items[0].genericSignature, "Ljava/util/List<Ljava/lang/String;>;");
  admin("revoke", reading);
  const comparisons = admin("approve", "fixtures/python/comparisons311.pyc", "python");
  const compared = (await call("list_functions", { project: comparisons })).items.find(fn => fn.name === "at_least");
  assert(compared);
  const lifted = await call("get_records", { project: comparisons, functionId: compared.id, view: "pseudocode" });
  assert(lifted.items.some(row => row.operation === "COMPARE_OP" && row.text.includes('">="')));
  admin("revoke", comparisons);
  console.log("GhostPython and GhostJVM CLI, MCP paging, project approval and live revocation passed");
} finally {
  await client.close();
  rmSync(root, { recursive: true, force: true });
}
