import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { typeConstraints } from "../Sources/GhostIntelligence/types.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-titan-types-"));
const env = { ...process.env, GHOST_STORE: join(dir, "store") };
const client = new Client({ name: "titan-types", version: "1" });
try {
  const source = join(dir, "test.S"), object = join(dir, "test.o");
  writeFileSync(source, `.text
.globl _roles
_roles:
  asr w2, w0, #3
  lsr w3, w0, #5
  add x0, x2, x3
  ret
.globl _many
_many:
  .rept 80
  add x0, x0, #1
  .endr
  ret
.globl _unknown
_unknown:
  ldr x0, [x1]
  ret
`);
  execFileSync("clang", ["-arch", "arm64", "-c", source, "-o", object]);
  const report = JSON.parse(execFileSync(process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI"), [object]));
  const fn = report.functions.find((f) => f.name === "_roles");
  const rows = typeConstraints(fn).rows;
  const mixed = rows.find((r) => r.interpretation === "mixed");
  assert.equal(mixed.op, "input");
  assert.equal(mixed.operationBits, null);
  assert.equal(mixed.carrierBits, 64);
  assert.deepEqual(mixed.witnesses.map((w) => [w.kind, w.bits]), [["signed", 32], ["unsigned", 32]]);
  for (const w of mixed.witnesses) {
    const op = fn.semantic.ssa.find((d) => d.id === w.consumer);
    assert.equal(w.address, op.address);
    assert.equal(op.operands[0], mixed.id);
  }
  assert(rows.some((r) => r.op === "ashr" && r.carrierBits === 64 && r.operationBits === 32));
  assert(rows.some((r) => r.op === "add" && r.interpretation === "unknown"));
  const damaged = structuredClone(fn);
  damaged.semantic.ssa.push(damaged.semantic.ssa[0]);
  assert.equal(typeConstraints(damaged).status, "unavailable");
  damaged.semantic.ssa.pop();
  damaged.semantic.ssa.at(-1).operands.push("missing-id");
  assert.equal(typeConstraints(damaged).status, "unavailable");
  const partial = report.functions.find((f) => f.name === "_unknown");
  assert.equal(typeConstraints(partial).status, "unavailable");

  const project = execFileSync(resolve("dist/ghost-project"), ["approve", object], { env, encoding: "utf8" }).trim();
  await client.connect(new StdioClientTransport({ command: resolve("dist/GhostMCP"), args: ["--profile", "compact"], env }));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 8);
  const request = async (args) => {
    const response = await client.callTool({ name: "ghost_evidence", arguments: { project, ...args } });
    assert(!response.isError, JSON.stringify(response.content));
    return JSON.parse(response.content[0].text).items[0];
  };
  const ref = "types:" + fn.address;
  const paged = [];
  let offset = 0;
  do {
    const result = await request({ refs: [ref], offset, limit: 1 });
    assert.equal(result.kind, "type-constraints");
    assert.equal(result.total, rows.length);
    assert.equal(result.rows.length, 1);
    paged.push(...result.rows);
    offset = result.next;
  } while (offset !== null);
  assert.deepEqual(paged, rows);
  const many = report.functions.find((f) => f.name === "_many");
  const expectedMany = typeConstraints(many).rows;
  assert(expectedMany.length > 80);
  const actualMany = [];
  let next = 0;
  do {
    const result = await request({ refs: ["types:" + many.address], offset: next, limit: 256, detail: "brief" });
    actualMany.push(...result.rows.filter((r) => r.id));
    next = result.next;
    if (next !== null) assert.equal(next, actualMany.length);
  } while (next !== null);
  assert.deepEqual(actualMany, expectedMany);
  assert.equal((await request({ refs: ["types:" + partial.address] })).status, "unavailable");
  console.log("Passed production SSA bit widths, mixed interpretations, uncertainty, malformed reports and Compact MCP paging");
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
