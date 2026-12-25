// ghost_decompile with bestEffort: labels, paging, refusals, old projects, and
// access withdrawn while the engine is working.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { boundaryRevision } from "../server/engine-revision.mjs";

const folder = mkdtempSync(join(tmpdir(), "ghost-best-effort-mcp-"));
const cli = resolve("dist/GhostCLI"), clients = [];
const env = { ...process.env, GHOST_STORE: join(folder, "store"), GHOST_REQUESTS_PER_MINUTE: "10000" };
delete env.GHOST_OFFLINE;
const manage = (...args) => execFileSync(resolve("dist/ghost-project"), args, { env, encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const edit = (work) => {
  const db = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"));
  try { db.exec("PRAGMA busy_timeout=5000"); return work(db); } finally { db.close(); }
};
const stored = (id) => edit((db) => db.prepare("SELECT report FROM projects WHERE id=?").get(id).report);
async function connect(command, extra = {}) {
  const c = new Client({ name: "ghost-best-effort-mcp", version: "1" });
  await c.connect(new StdioClientTransport({ command, env: { ...env, ...extra }, stderr: "ignore" }));
  clients.push(c);
  return async (args, name = "ghost_decompile") => {
    const r = await c.callTool({ name, arguments: args });
    if (r.isError) throw Error(r.structuredContent?.error ?? r.content[0].text);
    assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
    return r.structuredContent.data;
  };
}
const source = `
extern int outside(int);
struct record { unsigned id; unsigned long count; unsigned short tag; };
unsigned long update(unsigned long input, struct record *p) {
  p->id = input;
  return p->count + p->tag;
}
long plus(long x) { return x + 1; }
int calls(int x) { return outside(x) * 3 + x; }
int sum(const int *p, int n) { int s = 0; for (int i = 0; i < n; i++) s += p[i] / outside(i); return s; }
int large(volatile int *p) { ${Array.from({ length: 150 }, (_, i) => `if (p[${i}]) p[${i + 1}] = outside(${i});`).join(" ")} return 0; }
`;
const names = ["modeled", "inferred", "unverified", "declarations"];
const add = (a, b) => Object.fromEntries(names.map((n) => [n, a[n] + b[n]]));
const tally = (lines) => {
  const out = { modeled: 0, inferred: 0, unverified: 0, declarations: 0 };
  for (const l of lines) out[l.ir === "variable" ? "declarations" : l.confidence]++;
  return out;
};
let pages = 0;
try {
  // Give x86 alignment padding its own symbol after the 1024th instruction.
  writeFileSync(join(folder, "a.c"), source + `
__asm__(".text\\n.globl _edge\\n.p2align 2\\n_edge:\\n.rept 1023\\n"
#ifdef __arm64__
        "rbit x0,x0\\n"
#else
        "bswap %rax\\n"
#endif
        ".endr\\nret\\n.globl _after_edge\\n_after_edge:\\nret\\n");`);
  const call = await connect(resolve("dist/GhostMCP")), files = {};
  for (const arch of ["arm64", "x86_64"]) {
    const file = files[arch] = join(folder, arch + ".o");
    execFileSync("/usr/bin/clang", ["-arch", arch, "-O1", "-c", join(folder, "a.c"), "-o", file]);
    const id = manage("approve", file), before = stored(id), report = JSON.parse(before);
    assert.equal(report.boundaryRevision, boundaryRevision, "the server and the engine disagree on the boundary revision");
    assert(!before.includes('"bestEffort"'), "a saved report holds best-effort output");
    const at = (name) => report.functions.find((f) => f.name === name).address;
    const ask = (name, more = {}) => call({ project: id, address: at(name), bestEffort: true, ...more });
    const edge = await ask("_edge", { limit: 16 });
    assert.equal(edge.status, "partial");
    assert.equal(edge.bestEffort.status, "available");
    assert(edge.bestEffort.total >= 1024);
    const end = await ask("_edge", { offset: edge.bestEffort.total - 1, limit: 1 });
    assert.match(end.bestEffort.lines[0].text, /return/);
    assert.equal(end.bestEffort.next, null);
    for (const name of ["_plus", "_calls", "_sum", "_large"]) {
      // Everything outside the new field is the answer without it.
      const plain = await call({ project: id, address: at(name) }), off = await ask(name, { bestEffort: false });
      const { bestEffort, ...rest } = await ask(name);
      assert.deepEqual(rest, plain);
      assert.deepEqual(off, plain);
      assert(!("bestEffort" in plain) && bestEffort);
      assert.equal(plain.status, { _plus: "modeled", _large: "budget" }[name] ?? "partial");
    }
    for (const name of ["_calls", "_sum"]) {
      const engine = JSON.parse(execFileSync(cli, [file, "auto", "0", "32768", "--function", at(name)])).bestEffort;
      for (const limit of [1, 7, 256]) {
        let offset = 0;
        const seen = [];
        while (offset !== null) {
          const b = (await ask(name, { offset, limit })).bestEffort;
          assert.equal(b.status, "available");
          assert(b.lines.length <= limit && b.lines.every((l) => ["modeled", "inferred", "unverified"].includes(l.confidence)));
          assert(b.lines.every((l) => (l.confidence === "unverified") === !!l.why));
          assert.deepEqual(b.counts, tally(engine.lines));
          assert.deepEqual(b.limitations, engine.limitations);
          assert.equal(b.total, engine.lines.length);
          // Shown and left out add up to the whole, label by label.
          if (b.lines.length === b.total) assert.equal(b.omitted, null);
          else {
            assert.equal(b.omitted.lines, b.total - b.lines.length);
            assert.deepEqual(add(tally(b.lines), b.omitted), b.counts);
          }
          seen.push(...b.lines);
          offset = b.next;
          pages++;
        }
        assert.deepEqual(seen, engine.lines.map(({ address, ir, text, confidence, why }) => ({ address, ir, text, confidence, ...(why ? { why } : {}) })));
      }
      const past = (await ask(name, { offset: 100000 })).bestEffort;
      assert.deepEqual([past.lines, past.next, past.omitted.lines], [[], null, engine.lines.length]);
    }
    const typedArgs = { project: id, address: at("_update"), typed: true, limit: 2 };
    const expected = JSON.parse(execFileSync(cli, [file, "auto", "0", "32768", "--types", typedArgs.address])).bestEffort.typedReadable;
    const actual = [];
    for (let offset = 0; offset !== null;) {
      const page = (await call({ ...typedArgs, offset })).bestEffort;
      assert.equal(page.style, "typed", JSON.stringify(page));
      assert.equal(page.prototype, expected.prototype);
      assert.match(page.prototype, /inOutRecord/);
      assert.deepEqual(page.declarations, expected.declarations);
      actual.push(...page.lines);
      offset = page.next;
    }
    assert.deepEqual(actual, expected.lines);
    assert.equal((await ask("_calls", { typed: true })).bestEffort.status, "unavailable");
    assert.equal((await ask("_update", { readable: true })).bestEffort.style, "readable");
    assert.equal(stored(id), before);
    // The readable lines: the engine's own, page by page, with their sources.
    for (const name of ["_calls", "_sum"]) {
      const engine = JSON.parse(execFileSync(cli, [file, "auto", "0", "32768", "--readable", at(name)])).bestEffort;
      for (const limit of [3, 256]) {
        const seen = [];
        for (let offset = 0; offset !== null;) {
          const b = (await call({ project: id, address: at(name), readable: true, offset, limit })).bestEffort;
          assert.equal(b.style, "readable");
          assert.equal(b.total, engine.readable.lines.length);
          assert.deepEqual(b.original, { lines: engine.lines.length, hidden: engine.readable.hidden.length });
          assert(b.names.every((n) => b.lines.some((l) => l.text.includes(n.shown))));
          const page = add(tally(b.lines.map((l) => ({ ...l, ir: engine.lines[l.from[0]].ir }))), b.omitted ?? tally([]));
          assert.deepEqual(page, b.counts);
          seen.push(...b.lines);
          offset = b.next;
          pages++;
        }
        assert.deepEqual(seen, engine.readable.lines.map(({ address, from, text, confidence, why }) => ({ address, from, text, confidence, ...(why ? { why } : {}) })));
      }
      // Without the option, nothing of it shows.
      assert(!JSON.stringify(await ask(name)).includes('"readable"'));
    }
    for (const [name, why] of [["_plus", /fully modeled/], ["_large", /256 blocks or 1024 instructions/i]]) {
      const b = (await ask(name)).bestEffort;
      assert.deepEqual(Object.keys(b), ["status", "reason"]);
      assert.equal(b.status, "unavailable");
      assert.match(b.reason, why);
    }
    assert.equal(stored(id), before, "a request changed the saved report");

    // An older engine's project, with a note and with sharing.
    manage("note", id, at("_calls"), "comment", "kept");
    const old = { ...report };
    delete old.boundaryRevision;
    const age = (value) => edit((db) => db.prepare("UPDATE projects SET report=?,report_revision=report_revision+1 WHERE id=?").run(JSON.stringify(value), id));
    age(old);
    const { bestEffort, ...rest } = await ask("_calls");
    assert.deepEqual(rest, await call({ project: id, address: at("_calls") }));
    assert.match(bestEffort.reason, /older GHOST engine/);
    assert(!bestEffort.lines);
    assert.equal(JSON.parse(manage("inspect", id)).outdated, true);
    const other = manage("save", file, "auto", "0", "4096");
    assert.throws(() => manage("diff", id, at("_calls"), other, at("_calls")), /Different GHOST engine versions/);
    assert.equal(manage("reanalyze", id), id);
    const fresh = JSON.parse(manage("inspect", id));
    assert(!("outdated" in fresh) && fresh.notes.some((n) => n.text === "kept"));
    assert(JSON.parse(manage("list")).some((p) => p.id === id), "reanalysis dropped sharing");
    assert(!JSON.parse(manage("list")).some((p) => p.id === other), "a private project became shared");
    JSON.parse(manage("diff", id, at("_calls"), other, at("_calls")));
    assert.equal((await ask("_calls")).bestEffort.status, "available");
    // Saving the original file again refreshes it too, once.
    age({ ...report, boundaryRevision: boundaryRevision - 1 });
    assert.match((await ask("_calls")).bestEffort.reason, /older GHOST engine/);
    const revision = () => edit((db) => db.prepare("SELECT report_revision AS r FROM projects WHERE id=?").get(id).r);
    const r = revision();
    manage("save", file);
    manage("save", file);
    manage("reanalyze", id);
    assert.equal(revision(), r + 1);
    // Bounds that differ although the revision is the same.
    const moved = JSON.parse(stored(id));
    moved.functions.find((f) => f.address === at("_calls")).end = "0xfffff0";
    age(moved);
    assert.match((await ask("_calls")).bestEffort.reason, /other bounds/);
    edit((db) => db.prepare("UPDATE projects SET report=? WHERE id=?").run(before, id));
    // Saved bytes that are not the ones the identity was made from.
    edit((db) => db.prepare("UPDATE projects SET source=?,report_revision=report_revision+1 WHERE id=?").run(Buffer.from("other"), id));
    await assert.rejects(ask("_calls"), /identity cannot be verified/);
    edit((db) => db.prepare("UPDATE projects SET source=? WHERE id=?").run(readFileSync(file), id));
    await assert.rejects(call({ project: other, address: at("_calls"), bestEffort: true }), /unavailable or access revoked/);
  }

  // A copy of the server whose engine waits, so access can change meanwhile.
  const copy = join(folder, "copy");
  mkdirSync(join(copy, "dist"), { recursive: true });
  cpSync("server", join(copy, "server"), { recursive: true });
  for (const name of ["node_modules", "sdk", "Sources"]) symlinkSync(resolve(name), join(copy, name));
  cpSync("package.json", join(copy, "package.json"));
  writeFileSync(join(copy, "dist/GhostCLI"), `#!/bin/sh
cd "${copy}"
: > started
[ -e crash ] && exit 3
while [ ! -e go ]; do sleep 0.02; done
exec "${cli}" "$@"
`);
  writeFileSync(join(copy, "dist/GhostMCP"), `#!/bin/sh\nexec "${process.execPath}" "${copy}/server/ghost.mjs" "$@"\n`);
  for (const name of ["GhostCLI", "GhostMCP"]) chmodSync(join(copy, "dist", name), 0o755);
  const slow = await connect(join(copy, "dist/GhostMCP"));
  const id = manage("approve", files.arm64);
  const address = JSON.parse(stored(id)).functions.find((f) => f.name === "_calls").address;
  const during = async (change) => {
    for (const name of ["started", "go", "crash"]) rmSync(join(copy, name), { force: true });
    const reply = slow({ project: id, address, bestEffort: true }).then((value) => ({ value }), (error) => ({ error }));
    for (let i = 0; i < 300 && !existsSync(join(copy, "started")); i++) await sleep(10);
    assert(existsSync(join(copy, "started")), "the engine was not started");
    change();
    writeFileSync(join(copy, "go"), "");
    return reply;
  };
  assert.equal((await during(() => {})).value.bestEffort.status, "available");
  const changes = {
    revoked: () => manage("revoke", id),
    "revoked and granted again": () => { manage("revoke", id); manage("grant", id); },
    "MCP disabled": () => manage("disable"),
    offline: () => manage("offline"),
  };
  for (const [name, change] of Object.entries(changes)) {
    const { value, error } = await during(change);
    assert(!value && /revoked|disabled|changed|offline/i.test(error.message), `${name}: ${error?.message ?? "answered"}`);
    manage("grant", id);
    manage("enable");
    manage("online");
  }
  assert.equal((await during(() => {})).value.bestEffort.status, "available");
  // An engine that stops, and one that never ends.
  for (const name of ["started", "go"]) rmSync(join(copy, name), { force: true });
  const stuck = await slow({ project: id, address, bestEffort: true });
  assert.match(stuck.bestEffort.reason, /did not finish within 7 seconds/);
  assert.equal(stuck.status, "partial");
  writeFileSync(join(copy, "crash"), "");
  assert.match((await slow({ project: id, address, bestEffort: true })).bestEffort.reason, /without a readable result/);
  console.log(`PASS best-effort MCP: ${pages} pages on two architectures, 4 access changes during work, old projects, timeout and crash`);
} finally {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  rmSync(folder, { recursive: true, force: true });
}
