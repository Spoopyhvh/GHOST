// Comparison tools refuse projects from different engine versions and answer
// as before for projects from the same one, including the same older one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const folder = mkdtempSync(join(tmpdir(), "ghost-engine-versions-"));
const env = { ...process.env, GHOST_STORE: join(folder, "store"), GHOST_REQUESTS_PER_MINUTE: "10000" };
delete env.GHOST_OFFLINE;
const manage = (...args) => execFileSync(resolve("dist/ghost-project"), args, { env, encoding: "utf8", maxBuffer: 64 << 20, stdio: "pipe" }).trim();
const client = new Client({ name: "ghost-engine-versions", version: "1" });
try {
  const ids = [1, 2].map((n) => {
    writeFileSync(join(folder, n + ".c"), `long plus(long x) { return x + ${n}; }\nlong same(long x) { return x * 5; }\n`);
    execFileSync("/usr/bin/clang", ["-arch", "arm64", "-O1", "-c", join(folder, n + ".c"), "-o", join(folder, n + ".o")]);
    return manage("approve", join(folder, n + ".o"));
  });
  const lua = join(folder, "a.lua");
  writeFileSync(lua, "return 1\n");
  const script = manage("approve", lua, "lua");
  const store = (work) => {
    const db = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"));
    try { db.exec("PRAGMA busy_timeout=5000"); return work(db); } finally { db.close(); }
  };
  const reports = ids.map((id) => JSON.parse(store((db) => db.prepare("SELECT report FROM projects WHERE id=?").get(id).report)));
  // The boundary revision, or null for an engine that recorded none.
  const set = (n, boundary, engine = reports[n].info.engineRevision) => {
    const report = { ...reports[n], info: { ...reports[n].info, engineRevision: engine }, boundaryRevision: boundary };
    if (boundary === null) delete report.boundaryRevision;
    store((db) => db.prepare("UPDATE projects SET report=?,info=?,report_revision=report_revision+1 WHERE id=?").run(JSON.stringify(report), JSON.stringify(report.info), ids[n]));
  };
  await client.connect(new StdioClientTransport({ command: resolve("dist/GhostMCP"), env, stderr: "ignore" }));
  const at = reports.map((r) => Object.fromEntries(r.functions.map((f) => [f.name, f.address])));
  const pair = { project: ids[0], other: ids[1] }, here = { address: at[0]._plus }, both = { ...here, otherAddress: at[1]._plus };
  const carriers = { leftCarriers: ["x0"], rightCarriers: ["x0"], assume: [] };
  const calls = {
    compare_binaries: pair, match_functions: { ...pair, ...here }, get_function_diff: { ...pair, ...both },
    proof_compare_functions: { ...pair, ...both, ...carriers }, compare: pair, "compare functions": { ...pair, ...both },
    "compare formal": { ...pair, ...both, formal: true }, batch: { ops: [{ tool: "compare", args: pair }] },
  };
  const ask = async (name, swap) => {
    const args = swap && calls[name].other ? { ...calls[name], project: ids[1], other: ids[0],
      ...(calls[name].otherAddress ? { address: at[1]._plus, otherAddress: at[0]._plus } : calls[name].address ? { address: at[1]._plus } : {}) } : calls[name];
    const reply = await client.callTool({ name: "ghost_" + name.split(" ")[0], arguments: args });
    // Revision counters and digests of them change with every stored report.
    return reply.content[0].text.replace(/"(?:rev|otherRev|digest|d|localMs|ms|bytes|estTokens)":(?:"[^"]*"|[\d.]+)/g, "");
  };
  const all = async (swap) => Object.fromEntries(await Promise.all(Object.keys(calls).map(async (name) => [name, await ask(name, swap)])));
  const current = await all();
  for (const [name, text] of Object.entries(current)) assert(!/"error"|Different GHOST/.test(text), name + " " + text);
  assert.match(current.proof_compare_functions, /proven-different/);
  let refused = 0;
  for (const [left, right, engine] of [[null, 3], [3, null], [2, 3], [null, 2], [3, 3, "9.0.0"]]) {
    set(0, left, engine);
    set(1, right);
    const old = [left !== 3 || engine ? ids[0] : null, right !== 3 ? ids[1] : null].filter(Boolean);
    for (const swap of [false, true])
      for (const [name, text] of Object.entries(await all(swap))) {
        assert.match(text, /Different GHOST engine versions .*Reanalyze/, name);
        for (const id of ids) assert.equal(text.split("then compare")[0].split("Reanalyze ")[1].includes(id), old.includes(id), name);
        refused++;
      }
    // One project alone is still readable, and compared with itself.
    const self = await client.callTool({ name: "ghost_compare_binaries", arguments: { project: ids[0], other: ids[0] } });
    assert(!self.isError);
  }
  // Both from the same older engine: the answers are the ones it gave.
  set(0, null);
  set(1, null);
  const older = await all();
  for (const name of Object.keys(calls).filter((n) => !/proof|formal/.test(n))) assert.equal(older[name], current[name], name);
  const mixed = await client.callTool({ name: "ghost_compare_binaries", arguments: { project: ids[0], other: script } });
  assert(!/Different GHOST/.test(mixed.content[0].text));
  for (const id of ids) manage("reanalyze", id);
  assert.deepEqual(await all(), current);
  console.log(`PASS engine versions: ${refused} comparisons refused, same-version answers unchanged`);
} finally {
  await client.close().catch(() => {});
  rmSync(folder, { recursive: true, force: true });
}
