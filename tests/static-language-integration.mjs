import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
      const table = cli.language.functions.flatMap(fn => fn.instructions).find(op => op.mnemonic === "tableswitch");
      assert.equal(table.operandText, table.targets.map(t => (t.match ?? "default") + " → " + t.target).join(", "));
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
  const jarFile = "fixtures/jvm/example.jar";
  const jar = JSON.parse(execFileSync(join(bin, "GhostCLI"), [jarFile], { env })).language;
  assert.equal(jar.info.decodedClasses, 2);
  // Helpers read named inputs from stdin. A trailing '*' in a file name must
  // not reach Node's read grant, where it would be a prefix wildcard.
  const starred = join(root, "Reading*");
  copyFileSync("fixtures/jvm/Reading.class", starred);
  const viaStar = JSON.parse(execFileSync(join(bin, "GhostCLI"), [starred, "jvm"], { env, encoding: "utf8", timeout: 15000 }));
  assert.equal(viaStar.language.info.kind, "jvm");
  for (const helper of [[root, "jvm"], ["--lua", root]]) {
    const refused = spawnSync(join(bin, "GhostCLI"), helper, { env, encoding: "utf8", timeout: 15000 });
    assert.equal(refused.status, 1);
    assert.match(JSON.parse(refused.stdout).error, /regular file/);
  }
  const archive = admin("save", jarFile);
  await call("list_functions", { project: archive, query: "adjust" }, false);
  admin("grant", archive);
  const methods = await call("list_functions", { project: archive, query: "adjust" });
  assert.equal(methods.total, 2);
  const qualified = await call("list_functions", { project: archive, query: "EXAMPLE.JAREXAMPLE.ADJUST" });
  assert.equal(qualified.total, 1);
  const target = qualified.items[0];
  const args = { project: archive, functionId: target.id, view: "instructions" };
  const bytecode = await call("get_records", args);
  assert.equal(bytecode.memberPath, "example/JarExample.class");
  assert.deepEqual(bytecode.items.map(op => op.mnemonic), ["iload_0", "iconst_1", "iadd", "ireturn"]);
  const entries = await call("get_records", { project: archive, view: "classes", limit: 1 });
  assert.equal(entries.total, 2);
  assert.equal(entries.next, 1);
  const pool = await call("get_records", { project: archive, view: "constants", classId: target.classId });
  assert(pool.items.length && pool.items.every(c => c.classId === target.classId));
  const other = methods.items.find(fn => fn.classId !== target.classId);
  for (const [fn, expression] of [[target, "arg0 + 1"], [other, "arg0 * 2"]]) {
    const request = { project: archive, view: "pseudocode", functionId: fn.id, classId: fn.classId, limit: 1 };
    const first = await call("get_records", request);
    assert.equal(first.status, "straight-line");
    assert.equal(first.memberPath, fn.memberPath);
    assert.equal(first.items[0].text, "int v0 = " + expression + ";");
    assert.equal(first.next, 1);
    const last = await call("get_records", { ...request, offset: first.next });
    assert.equal(last.items[0].text, "return v0;");
    assert.equal(last.next, null);
  }
  const divided = jar.functions.find(fn => fn.name === "divideOrDefault");
  assert.equal(divided.pseudocode.status, "structured");
  assert(divided.pseudocode.lines.some(line => line.operation === "ifne" && /\bif\s*\(/.test(line.text)));
  assert(divided.pseudocode.lines.some(line => line.operation === "idiv" && line.text.includes("/")));
  const branchPage = await call("get_records", { project: archive, view: "pseudocode", functionId: divided.id });
  assert.equal(branchPage.status, "structured");
  assert.equal(branchPage.memberPath, divided.memberPath);
  assert.deepEqual(branchPage.items, divided.pseudocode.lines);
  await call("get_records", { ...args, view: "pseudocode", classId: other.classId }, false);
  await call("get_records", { ...args, classId: other.classId }, false);
  admin("revoke", archive);
  await call("get_records", args, false);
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
  console.log("GhostPython, GhostJVM and JAR CLI, MCP paging, project approval and live revocation passed");
} finally {
  await client.close();
  rmSync(root, { recursive: true, force: true });
}
