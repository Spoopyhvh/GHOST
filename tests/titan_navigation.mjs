import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const dir = mkdtempSync(join(tmpdir(), "titan-nav-"));
const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const client = new Client({ name: "titan-navigation", version: "1" });
try {
  const env = { ...process.env, GHOST_STORE: join(dir, "store") };
  const obj = join(dir, "frame.o");
  execFileSync("clang", ["-arch", "arm64", "-c", "fixtures/holdout/native_flags_and_bytes.S", "-o", obj]);
  const universal = resolve("fixtures/branches-fat");
  const slices = readFileSync(universal);
  for (const slice of ["0", "1"]) {
    const capture = JSON.parse(execFileSync(join(root, "GhostCLI"), [universal, "auto", slice]));
    const rows = capture.functions.flatMap((f) => f.semantic.ir ?? []);
    assert(rows.length);
    for (const row of rows) {
      const offset = Number(row.fileOffset);
      assert(offset >= Number(capture.info.sliceOffset));
      assert.equal(row.bytes, slices.subarray(offset, offset + row.bytes.length / 2).toString("hex"));
    }
  }
  const data = readFileSync(obj);
  const report = JSON.parse(execFileSync(join(root, "GhostCLI"), [obj]));
  const fn = report.functions.find((f) => f.name === "_held_stack_phi");
  for (const ir of fn.semantic.ir) {
    const start = Number(ir.fileOffset);
    assert.equal(ir.bytes, data.subarray(start, start + ir.bytes.length / 2).toString("hex"));
  }
  const load = fn.semantic.ir.find((r) => r.memoryAccess?.access === "read");
  const expr = report.functions.find((f) => f.semantic.lines?.some((l) => l.expressionDefinition));
  const project = execFileSync(join(root, "ghost-project"), ["approve", obj], { env, encoding: "utf8" }).trim();
  await client.connect(new StdioClientTransport({command: join(root, "GhostMCP"), args: ["--profile", "compact"], env}));
  const refs = ["mem:" + load.address, "alias:" + load.address, "expr:" + expr.address, "ssa:" + fn.address];
  const r = await client.callTool({name: "ghost_evidence", arguments: {project, refs, detail: "detailed"}});
  assert(!r.isError);
  const [mem, alias, expressions, ssa] = JSON.parse(r.content[0].text).items;
  assert(mem.rows.some((row) => row[1] === "possible"));
  assert(alias.rows.some((row) => row[4] === "overlapping"));
  assert.equal(ssa.validation.status, "validated", JSON.stringify(ssa.validation));
  for (const [address, id,, bits] of expressions.rows) {
    const def = expr.semantic.ssa.find((d) => d.id === id);
    assert.equal(def.address, address);
    assert.equal(def.operationBits, bits);
  }
  assert(expressions.rows.length);
  console.log("Passed original byte offsets, expression navigation, validated SSA, byte reaching stores and alias references");
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
