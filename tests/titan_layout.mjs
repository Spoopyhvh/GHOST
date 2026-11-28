import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { objectLayout } from "../Sources/GhostIntelligence/layout.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-layout-"));
const client = new Client({ name: "layout-test", version: "1" });
const cli = process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI");
const compile = (name, code) => {
  const path = join(dir, name), object = path + ".o";
  writeFileSync(path, code);
  execFileSync("clang", ["-arch", "arm64", "-O1", "-c", path, "-o", object]);
  return { report: JSON.parse(execFileSync(cli, [object])), object };
};
function identify(report, name) {
  const fn = report.functions.find((f) => f.name === "_" + name);
  const ins = report.instructions.filter((i) => BigInt(i.address) >= BigInt(fn.address) && BigInt(i.address) < BigInt(fn.end));
  return { fn, ins, ...objectLayout(report.info, fn, ins) };
}
try {
  const { report, object } = compile("fields.c", `
#include <stddef.h>
#include <stdint.h>
struct fields { uint8_t head; uint32_t value; uint64_t tail; };
_Static_assert(offsetof(struct fields, value)==4 && offsetof(struct fields, tail)==8, "ABI");
uint64_t modify(volatile struct fields *p, uint64_t v) {
    p->tail = v;
    return p->head + p->value;
}
`);
  const typed = identify(report, "modify");
  assert.equal(typed.status, "available");
  assert.deepEqual(typed.rows.map((r) => [r.offset, r.bytes, r.access]).sort((a,b) => a[0]-b[0]),
    [[0,1,"read"],[4,4,"read"],[8,8,"write"]]);
  assert(typed.rows.every((r) => r.pattern === "multiple-offsets" && r.base === "x0" &&
    r.firstAccess === typed.rows[0].instruction && typed.ins.find((i) => i.address === r.instruction).bytes === r.encoding));

  const assembly = compile("lifetime.S", `
.text
.globl _changes
_changes:
  ldr w8, [x0, #4]
  mov w0, w1
  str x8, [x0, #8]
  ldr x0, [x0, #16]
  ldrb w8, [x0]
  bl _elsewhere
  ldr w8, [x0, #12]
  ldr x8, [x0], #8
  str w8, [x0, #4]
  cbnz w8, Lexit
  ldr w8, [x0, #12]
Lexit:
  ret
.globl _relocated
_relocated:
  ldr x8, [x0, #8]
  ldr x1, [x0, _external@PAGEOFF]
  ldurh w2, [x0, #-2]
  ldr w3, [x0, #8]
  ldr x4, [x0, #8]
  ret
`).report;
  const changed = identify(assembly, "changes");
  assert.deepEqual(changed.rows.map((r) => r.pattern), [
    "single-offset", "multiple-offsets", "multiple-offsets", "single-offset",
    "single-offset", "single-offset", "single-offset"]);
  assert.equal(changed.rows[1].firstAccess, changed.rows[2].firstAccess);
  assert.equal(new Set(changed.rows.map((r) => r.firstAccess)).size, 6);
  const relocated = identify(assembly, "relocated");
  assert(assembly.instructions.some((r) => r.mnemonic === "ldr" && r.resolution === "pending object-file relocation"));
  assert.deepEqual(relocated.rows.map((r) => [r.offset, r.bytes, r.pattern]), [
    [8,8,"single-offset"],[-2,2,"multiple-offsets"],[8,4,"multiple-offsets"],[8,8,"multiple-offsets"]]);
  assert.equal(objectLayout(report.info, typed.fn, typed.ins.slice(1)).status, "unavailable");
  assert.equal(objectLayout({architecture:"x86_64"}, typed.fn, typed.ins).status, "unavailable");
  const env = {...process.env, GHOST_STORE: join(dir, "store")};
  const project = execFileSync(resolve("dist/ghost-project"), ["approve", object], {env,encoding:"utf8"}).trim();
  await client.connect(new StdioClientTransport({command: resolve("dist/GhostMCP"),args:["--profile","compact"],env}));
  const rows = [];
  let offset = 0;
  do {
    const res = await client.callTool({name:"ghost_evidence", arguments:{
      project, refs:["layout:" + typed.fn.address], limit:1, offset}});
    assert(!res.isError, JSON.stringify(res.content));
    const item = JSON.parse(res.content[0].text).items[0];
    assert.equal(item.kind,"object-access-layout");
    assert.equal(item.total,3);
    rows.push(...item.rows);
    offset = item.next;
  } while (offset !== null);
  assert.deepEqual(rows,typed.rows);
  console.log("Validated ARM64 byte, word and doubleword source fields, subregister and self-load lifetimes, call, writeback and block barriers, missing evidence and paged Compact retrieval.");
} finally {
  await client.close();
  rmSync(dir, {recursive:true, force:true});
}
