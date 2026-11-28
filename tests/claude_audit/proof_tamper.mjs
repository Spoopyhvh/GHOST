// GHOST 9.1 audit: persisted analysis must never bypass instruction evidence.
// Two genuinely different ARM64 leaves (x+1 vs x+2). The saved report of the
// second is edited coherently in SQLite so its IR and SSA claim "+1". A proof
// must not return proven-equivalent from the forged record. Separately, the
// stored source bytes are altered with and without updating source_hash.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const temp = mkdtempSync(join(tmpdir(), "ghost-tamper-"));
const env = { ...process.env, GHOST_STORE: join(temp, "store") };
const run = (exe, args) => execFileSync(exe, args, { env, encoding: "utf8" }).trim();
const results = {};
try {
  const ids = [];
  for (const [name, k] of [["one", 1], ["two", 2]]) {
    writeFileSync(join(temp, name + ".S"), `.text\n.globl _f\n_f:\n  add x0, x0, #${k}\n  ret\n`);
    run("/usr/bin/clang", ["-arch", "arm64", "-c", join(temp, name + ".S"), "-o", join(temp, name + ".o")]);
    ids.push(run(join(root, "ghost-project"), ["approve", join(temp, name + ".o")]));
  }
  const db = new DatabaseSync(join(temp, "store/projects.sqlite3"));
  const call = async (label) => {
    const c = new Client({ name: "tamper", version: "1" });
    await c.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env, stderr: "ignore" }));
    const r = await c.callTool({ name: "ghost_proof_compare_functions", arguments: {
      project: ids[0], address: "0x0", other: ids[1], otherAddress: "0x0", leftCarriers: ["x0"], rightCarriers: ["x0"] } });
    await c.close();
    const status = r.isError ? "error" : r.structuredContent.data.status;
    results[label] = status;
    return status;
  };
  assert.equal(await call("genuine"), "proven-different");
  // Coherent forgery: rewrite "#2" to "#1" everywhere in the second report.
  const original = db.prepare("SELECT report FROM projects WHERE id=?").get(ids[1]).report;
  const forged = JSON.parse(original);
  const fn = forged.functions.find((f) => f.name === "_f");
  for (const row of [...fn.semantic.ir, ...fn.semantic.ssa])
    row.operands = row.operands.map((o) => (o === "#2" ? "#1" : o));
  db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?").run(JSON.stringify(forged), ids[1]);
  assert.notEqual(await call("coherentForgedIRSSA"), "proven-equivalent", "forged saved IR/SSA produced a certificate");
  db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?").run(original, ids[1]);
  // Source byte tampering: patch the immediate to #1 in the stored bytes.
  const src = Buffer.from(db.prepare("SELECT source FROM projects WHERE id=?").get(ids[1]).source);
  const at = src.indexOf(Buffer.from([0x00, 0x08, 0x00, 0x91])); // add x0, x0, #2
  assert(at > 0, "expected instruction encoding not found");
  const patched = Buffer.from(src); patched.writeUInt32LE(0x91000400, at); // add x0, x0, #1
  db.prepare("UPDATE projects SET source=? WHERE id=?").run(patched, ids[1]);
  assert.notEqual(await call("sourceBytesWithStaleHash"), "proven-equivalent");
  db.prepare("UPDATE projects SET source_hash=? WHERE id=?").run(createHash("sha256").update(patched).digest("hex"), ids[1]);
  assert.notEqual(await call("sourceBytesWithUpdatedHash"), "proven-equivalent");
  db.close();
  console.log(JSON.stringify(results));
  console.log("PASS forged IR/SSA and altered source bytes never produced an equivalence certificate");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
