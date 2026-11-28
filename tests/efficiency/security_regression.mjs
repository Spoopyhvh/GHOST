// GHOST 9.2 efficiency security regression suite.
//
// Compound tools, the persistent cache, evidence references, unchanged
// markers and batching each add new paths to project data. Every check below
// uses disposable synthetic projects; canaries mark data that must never be
// delivered.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const out = process.argv[2] ?? "dist/v92/security-regression.json";
const fx = buildFixture({ prefix: "ghost-effsec-" });
const P = fx.ids.native, V2 = fx.ids.nativeV2, L = fx.ids.lua;
const results = {};
const fileHash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const originals = Object.fromEntries(Object.entries(fx.files).map(([k, p]) => [k, fileHash(p)]));

// An unapproved project whose names, strings and notes carry canaries.
const canarySrc = join(fx.temp, "CANARYB_secret.c");
writeFileSync(canarySrc, 'const char *canaryb_s(void){return "CANARYB_STRING";}\nint canaryb_secret_fn(int x){return x^0x5a;}\n');
execFileSync("/usr/bin/clang", ["-arch", "arm64", "-O1", "-c", canarySrc, "-o", join(fx.temp, "CANARYB.o")]);
const B = fx.admin("save", join(fx.temp, "CANARYB.o"));
fx.admin("note", B, "0x0", "comment", "CANARYB_NOTE");
const CANARIES = ["CANARYB", "canaryb", "PRIVATE_FIXTURE"];

async function connect(profile = "compact", extraEnv = {}) {
  const c = new Client({ name: "ghost-effsec", version: "1" });
  await c.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), args: ["--profile", profile],
    env: { ...fx.env, ...extraEnv }, stderr: "ignore" }));
  return c;
}
async function call(c, name, args) {
  try {
    const r = await c.callTool({ name, arguments: args });
    const text = r.content?.map((x) => x.text ?? "").join("") ?? "";
    return { ok: !r.isError, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  } catch (error) {
    return { ok: false, text: String(error.message), json: null };
  }
}
function noCanary(label, text) {
  for (const k of CANARIES) assert(!text.includes(k), `${label} leaked ${k}: ${text.slice(0, 300)}`);
}

const c = await connect();
const all = [];
const run = async (name, args) => { const r = await call(c, name, args); all.push([name, r.text]); return r; };

// 1. Profile enforcement: legacy tools are not callable through Compact.
{
  const r = await run("ghost_disassemble", { project: P, address: "0x0" });
  assert(!r.ok && /not found|unknown tool/i.test(r.text), r.text);
  const { tools } = await c.listTools();
  assert.equal(tools.length, 8);
  results.profileEnforcement = { compactTools: tools.length, legacyCallRejected: true };
}

// 2. Unapproved project: every compound entry point rejects it.
{
  const probes = [
    ["ghost_overview", { project: B }], ["ghost_analyze", { project: B, targets: ["0x0"] }],
    ["ghost_trace", { project: B, target: "0x0" }], ["ghost_compare", { project: P, other: B }],
    ["ghost_compare", { project: P, address: fx.fns.helper, other: B, otherAddress: "0x0" }],
    ["ghost_evidence", { project: B, refs: ["fn:0x0"] }], ["ghost_resume", { project: B }],
    ["ghost_batch", { project: B, ops: [{ tool: "overview", args: {} }] }],
  ];
  for (const [n, a] of probes) {
    const r = await run(n, a);
    assert(!r.ok, n + " accepted an unapproved project");
    noCanary(n, r.text);
  }
  // Batch operations naming the unapproved project fail individually.
  const r = await run("ghost_batch", { project: P, ops: [{ tool: "analyze", args: { project: B, targets: ["0x0"] } }, { tool: "overview", args: {} }] });
  assert(r.ok);
  assert(r.json.ops[0].error && !r.json.ops[1].error);
  noCanary("batch", r.text);
  const s = await run("ghost_search", { query: "canaryb" });
  assert(s.ok && s.json.total === 0, s.text);
  const s2 = await run("ghost_search", { query: "CANARYB", project: B });
  assert(!s2.ok);
  const o = await run("ghost_overview", {});
  assert(!o.text.includes(B));
  results.unapprovedProject = { probes: probes.length + 3, rejected: true, searchHits: 0 };
}

// 3. Private evidence and investigations never appear.
{
  const a = await run("ghost_analyze", { project: P, targets: [fx.fns.mix], detail: "detailed" });
  assert(a.ok); noCanary("analyze private evidence", a.text);
  const e = await run("ghost_evidence", { project: P, refs: ["ev:" + fx.evidence.private, "inv:" + fx.investigation.private] });
  assert(e.ok && e.json.items.every((i) => i.error), e.text); noCanary("evidence private", e.text);
  const r = await run("ghost_resume", { project: P, investigation: fx.investigation.private });
  assert(!r.ok); noCanary("resume private", r.text);
  const l = await run("ghost_resume", { project: P });
  assert(!l.text.includes(fx.investigation.private));
  const s = await run("ghost_search", { query: "PRIVATE_FIXTURE", kinds: ["evidence", "annotation"] });
  assert.equal(s.json.total, 0);
  results.privateRecords = { hidden: true };
}

// 4. References are scoped, validated and never credentials.
{
  const bad = await run("ghost_evidence", { project: P, refs: ["../../etc/passwd"] });
  assert(!bad.ok);
  const stale = await run("ghost_evidence", { project: P, refs: ["fn:" + fx.fns.helper], rev: "r:000000000000:9:9.1.0" });
  assert(!stale.ok && /Stale reference/.test(stale.text));
  // A reference copied from the unapproved project resolves only inside the
  // caller's project, which here has a different function at 0x0.
  const scoped = await run("ghost_evidence", { project: P, refs: ["fn:0x0", "bytes:0x0-0x8"] });
  assert(scoped.ok); noCanary("scoped ref", scoped.text);
  const big = await run("ghost_evidence", { project: P, refs: ["bytes:0x0-0x2000"] });
  assert(big.json.items[0].error);
  const known = (await run("ghost_analyze", { project: P, targets: [fx.fns.helper] })).json.digest;
  // A digest is not a credential: replaying it against the unapproved project fails.
  const replay = await run("ghost_analyze", { project: B, targets: ["0x0"], known: [known] });
  assert(!replay.ok && !/unchanged/.test(replay.text));
  results.references = { malformedRejected: true, staleRejected: true, scoped: true, oversizedRejected: true, digestNotCredential: true };
}

// 5. Batch abuse.
{
  const shell = await run("ghost_batch", { project: P, ops: [{ tool: "shell", args: { cmd: "id" } }] });
  assert(!shell.ok);
  const nested = await run("ghost_batch", { project: P, ops: [{ tool: "batch", args: {} }] });
  assert(!nested.ok);
  const many = await run("ghost_batch", { project: P, ops: Array.from({ length: 17 }, () => ({ tool: "overview", args: {} })) });
  assert(!many.ok);
  const extra = await run("ghost_batch", { project: P, ops: [{ tool: "analyze", args: { targets: ["helper"], path: "/etc/passwd" } }] });
  assert(extra.ok && /Invalid arguments/.test(extra.json.ops[0].error));
  const dup = await run("ghost_batch", { project: P, ops: Array.from({ length: 16 }, () => ({ tool: "analyze", args: { targets: ["helper"] } })) });
  assert.equal(dup.json.ops.filter((o) => "duplicateOf" in o).length, 15);
  const formal = await run("ghost_batch", { project: P, ops: [0, 1, 2].map((i) => ({ tool: "compare", args: { address: fx.fns.ident, otherAddress: i ? fx.fns.lowOnly : fx.fns.ident, formal: true, detail: i === 2 ? "standard" : "brief" } })) });
  assert(/At most two formal comparisons/.test(formal.text));
  results.batch = { unknownToolRejected: true, nestingRejected: true, maxOpsEnforced: true, unknownArgumentsRejected: true, duplicatesCollapsed: 15, formalCapped: true };
}

// 6. Oversized requests and responses.
{
  const q = await run("ghost_search", { query: "x".repeat(129) });
  assert(!q.ok);
  // Requests over the 64 KiB stdio limit close that session by design (the
  // framing cannot be resynchronized). Use a separate connection.
  const sacrificial = await connect();
  const huge = await call(sacrificial, "ghost_analyze", { project: P, targets: ["a".repeat(70000)] });
  assert(!huge.ok);
  try { await sacrificial.close(); } catch {}
  const det = await run("ghost_analyze", { project: fx.ids.large, targets: ["stage_1", "stage_2", "stage_3", "stage_4", "stage_5", "stage_6", "stage_7", "main"], detail: "detailed" });
  assert(det.ok && Buffer.byteLength(det.text) <= 64000 * 1.05 + 2048, "detailed exceeded budget: " + det.text.slice(0, 300));
  const brief = await run("ghost_analyze", { project: fx.ids.large, targets: ["stage_1", "stage_2", "stage_3", "stage_4", "stage_5", "stage_6", "stage_7", "main"] });
  assert(brief.json.truncated === true || Buffer.byteLength(brief.text) <= 4200, "brief silently exceeded budget");
  if (brief.json.truncated) assert(/"omitted":/.test(brief.text), "truncation without omission markers");
  assert.equal(brief.json.functions.length, 8, "a function analysis was dropped");
  // Other sessions are unaffected by the oversized request.
  assert((await run("ghost_overview", {})).ok);
  const fresh = await connect();
  assert((await call(fresh, "ghost_overview", {})).ok);
  await fresh.close();
  results.oversized = { longQueryRejected: true, oversizedRequestRejected: true, detailedBytes: Buffer.byteLength(det.text),
    briefBytes: Buffer.byteLength(brief.text), briefTruncatedWithMarkers: brief.json.truncated === true };
}

// 7. Revocation, including revocation while requests are in flight.
{
  const warm = await run("ghost_analyze", { project: P, targets: [fx.fns.classify] });
  assert(warm.ok);
  fx.admin("revoke", P);
  for (const [n, a] of [["ghost_analyze", { project: P, targets: [fx.fns.classify] }], ["ghost_overview", { project: P }],
    ["ghost_evidence", { project: P, refs: ["fn:" + fx.fns.classify] }], ["ghost_compare", { project: V2, other: P }],
    ["ghost_resume", { project: P, investigation: fx.investigation.id }],
    ["ghost_analyze", { project: P, targets: [fx.fns.classify], known: [warm.json.digest] }]]) {
    const r = await run(n, a);
    assert(!r.ok, n + " served a revoked project from cache");
  }
  const s = await run("ghost_search", { query: "classify" });
  assert(s.json.hits.every((h) => !P.startsWith(h[0])), "revoked project in search");
  fx.admin("grant", P);
  assert((await run("ghost_analyze", { project: P, targets: [fx.fns.classify] })).ok);

  // Concurrent: 48 requests in flight, revoked part way.
  const pending = Array.from({ length: 48 }, (_, i) => call(c, "ghost_analyze", { project: P, targets: [[fx.fns.classify, fx.fns.helper, fx.fns.mix, fx.fns.dispatch][i % 4]], detail: i % 2 ? "standard" : "brief" })
    .then((r) => ({ ...r, at: performance.now() })));
  await new Promise((r) => setTimeout(r, 15));
  fx.admin("revoke", P);
  const revokedAt = performance.now();
  const settled = await Promise.all(pending);
  const after = settled.filter((r) => r.ok && r.at > revokedAt + 250);
  assert.equal(after.length, 0, "success delivered well after revocation");
  const post = await run("ghost_analyze", { project: P, targets: [fx.fns.helper] });
  assert(!post.ok);
  // The audit log is linearized with delivery: no ok row after the revocation.
  const db = new DatabaseSync(join(fx.env.GHOST_STORE, "projects.sqlite3"));
  const okAfter = db.prepare("SELECT count(*) AS n FROM request_audit WHERE project=? AND outcome='ok' AND time > (SELECT max(time) FROM request_audit WHERE project=? AND outcome<>'ok')").get(P, P).n;
  db.close();
  assert.equal(okAfter, 0);
  fx.admin("grant", P);
  results.revocation = { cachedResultsDenied: true, concurrentInFlight: 48, deliveredBeforeRevocation: settled.filter((r) => r.ok).length,
    deliveredAfter: after.length, auditOkAfterRevocation: okAfter };
}

// 8. Evidence sharing withdrawn concurrently with resume.
{
  const before = await run("ghost_resume", { project: P, investigation: fx.investigation.id });
  assert(before.ok && before.text.includes(fx.evidence.shared));
  fx.admin("evidence-share", P, fx.evidence.shared, "off");
  const r = await run("ghost_resume", { project: P, investigation: fx.investigation.id });
  assert(r.ok && !r.text.includes(fx.evidence.shared), "withdrawn evidence still listed");
  const a = await run("ghost_analyze", { project: P, targets: [fx.fns.classify] });
  assert(!a.text.includes(fx.evidence.shared));
  fx.admin("evidence-share", P, fx.evidence.shared, "on");
  results.sharingWithdrawal = { hiddenImmediately: true };
}

// 9. Modified analysis reports invalidate cached results; forged proof
//    evidence never yields an equivalence certificate through compound tools.
{
  const db = new DatabaseSync(join(fx.env.GHOST_STORE, "projects.sqlite3"));
  const before = await run("ghost_analyze", { project: P, targets: [fx.fns.helper] });
  const row = db.prepare("SELECT report FROM projects WHERE id=?").get(P);
  const report = JSON.parse(row.report);
  report.functions.find((f) => f.address === fx.fns.helper).name = "_helper_renamed_by_report_edit";
  db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?").run(JSON.stringify(report), P);
  const after = await run("ghost_analyze", { project: P, targets: [fx.fns.helper] });
  assert(after.text.includes("_helper_renamed_by_report_edit"), "stale cached analysis served after report change");
  assert.notEqual(before.json.rev, after.json.rev);
  const stale = await run("ghost_evidence", { project: P, refs: ["fn:" + fx.fns.helper], rev: before.json.rev });
  assert(!stale.ok);
  // Forge: make low_only's stored IR/SSA identical to ident's (a coherent forgery).
  const forged = JSON.parse(db.prepare("SELECT report FROM projects WHERE id=?").get(P).report);
  const ident = forged.functions.find((f) => f.address === fx.fns.ident), low = forged.functions.find((f) => f.address === fx.fns.lowOnly);
  low.semantic = JSON.parse(JSON.stringify(ident.semantic).replaceAll(`"${fx.fns.ident}"`, `"${fx.fns.lowOnly}"`));
  db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?").run(JSON.stringify(forged), P);
  const proof = await run("ghost_compare", { project: P, address: fx.fns.ident, otherAddress: fx.fns.lowOnly, formal: true });
  assert(proof.ok);
  assert.notEqual(proof.json.formal.status, "proven-equivalent", "forged evidence certified through ghost_compare");
  const batchProof = await run("ghost_batch", { project: P, ops: [{ tool: "compare", args: { address: fx.fns.ident, otherAddress: fx.fns.lowOnly, formal: true } }] });
  assert.notEqual(batchProof.json.ops[0].formal?.status, "proven-equivalent");
  const refProof = await run("ghost_evidence", { project: P, refs: [`proof:${fx.fns.ident}:${fx.fns.lowOnly}`] });
  assert.notEqual(refProof.json.items[0].formal?.status, "proven-equivalent");
  // Restore the genuine report.
  db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?").run(row.report, P);
  db.close();
  results.modifiedReports = { cacheInvalidated: true, staleRevisionRejected: true, forgedProofStatus: proof.json.formal.status,
    batchForgedStatus: batchProof.json.ops[0].formal?.status, refForgedStatus: refProof.json.items[0].formal?.status };
}

// 10. Cache corruption (row and file) and interrupted writes.
{
  const cachePath = join(fx.env.GHOST_STORE, "analysis-cache.sqlite3");
  const fresh = await run("ghost_overview", { project: fx.ids.large });
  await c.close();
  const db = new DatabaseSync(cachePath);
  const n = db.prepare("UPDATE entries SET value=substr(value,1,length(value)-10)||'CORRUPTED!' WHERE kind='overview'").run().changes;
  db.close();
  assert(n > 0);
  let c2 = await connect();
  const again = await call(c2, "ghost_overview", { project: fx.ids.large });
  assert.equal(again.json.digest, fresh.json.digest, "corrupted cache row changed the result");
  await c2.close();
  writeFileSync(cachePath, "this is not a sqlite database".repeat(100));
  try { writeFileSync(cachePath + "-wal", "garbage"); } catch {}
  c2 = await connect();
  const recovered = await call(c2, "ghost_overview", { project: fx.ids.large });
  assert(recovered.ok && recovered.json.digest === fresh.json.digest, "server did not recover from a damaged cache file");
  await c2.close();
  // Interrupted writes: kill the server with SIGKILL during cold-cache work.
  fx.admin("cache-clear");
  for (let round = 0; round < 3; round++) {
    const child = spawn(join(root, "GhostMCP"), ["--profile", "compact"], { env: fx.env, stdio: ["pipe", "pipe", "ignore"] });
    const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "kill", version: "1" }, capabilities: {} } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    for (let i = 0; i < 40; i++)
      send({ jsonrpc: "2.0", id: 10 + i, method: "tools/call", params: { name: "ghost_analyze", arguments: { project: fx.ids.large, targets: ["stage_" + (i * 3 + round)] } } });
    await new Promise((r) => setTimeout(r, 120 + round * 60));
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
  const check = new DatabaseSync(cachePath);
  const integrity = Object.values(check.prepare("PRAGMA integrity_check").get())[0];
  const bad = check.prepare("SELECT key,value,digest FROM entries").all().filter((r) => createHash("sha256").update(r.value).digest("hex") !== r.digest).length;
  check.close();
  assert.equal(integrity, "ok");
  assert.equal(bad, 0);
  c2 = await connect();
  const post = await call(c2, "ghost_analyze", { project: fx.ids.large, targets: ["stage_3"] });
  assert(post.ok);
  await c2.close();
  results.cacheCorruption = { corruptedRowsRecomputed: n, damagedFileRecovered: true, killedDuringWrites: 3, integrity, digestMismatches: bad };
}

// 11. Concurrent cache access from two servers and four workers each.
{
  fx.admin("cache-clear");
  const [x, y] = [await connect(), await connect()];
  const targets = Array.from({ length: 24 }, (_, i) => "stage_" + (i * 5));
  const work = (cl) => Promise.all(targets.map((t) => call(cl, "ghost_analyze", { project: fx.ids.large, targets: [t] })));
  const [rx, ry] = await Promise.all([work(x), work(y)]);
  const mismatched = rx.filter((r, i) => !r.ok || !ry[i].ok || r.json.digest !== ry[i].json.digest).length;
  assert.equal(mismatched, 0, "concurrent servers disagreed");
  await x.close(); await y.close();
  results.concurrentCache = { servers: 2, requestsEach: targets.length, mismatched };
}

// 12. Resource exhaustion: flood beyond the queue; the server stays responsive.
{
  const cl = await connect("compact", { GHOST_REQUESTS_PER_MINUTE: "10000" });
  const flood = await Promise.all(Array.from({ length: 160 }, (_, i) =>
    call(cl, "ghost_analyze", { project: fx.ids.large, targets: ["stage_" + (i % 160)], detail: "detailed" })));
  const full = flood.filter((r) => /queue full/i.test(r.text)).length;
  const ok = flood.filter((r) => r.ok).length;
  const after = await call(cl, "ghost_overview", {});
  assert(after.ok, "server unresponsive after flood");
  await cl.close();
  results.exhaustion = { flood: 160, ok, queueFull: full, otherErrors: flood.length - ok - full, responsiveAfter: true };
}

// 13. Emergency disconnect and offline mode.
{
  const cl = await connect();
  fx.admin("disable");
  const r = await call(cl, "ghost_analyze", { project: P, targets: [fx.fns.helper] });
  assert(!r.ok && /disabled/i.test(r.text));
  const b = await call(cl, "ghost_batch", { ops: [{ tool: "overview", args: {} }] });
  assert(!b.ok);
  fx.admin("enable");
  assert((await call(cl, "ghost_analyze", { project: P, targets: [fx.fns.helper] })).ok);
  fx.admin("offline");
  const off = await call(cl, "ghost_overview", {});
  assert(!off.ok && /offline/i.test(off.text));
  await cl.close();
  let refused = false;
  try { const c3 = await connect(); await c3.listTools(); await c3.close(); } catch { refused = true; }
  fx.admin("online");
  results.disconnect = { disableDenied: true, reenableRestores: true, offlineDenied: true, offlineStartRefused: refused };
}

// 14. Original inputs unchanged; stored bytes verified.
{
  for (const [k, p] of Object.entries(fx.files)) assert.equal(fileHash(p), originals[k], k + " changed");
  for (const id of [P, V2, L, fx.ids.large]) assert.equal(JSON.parse(fx.admin("verify", id)).status, "verified");
  results.integrity = { originalFilesUnchanged: true, storedSourcesVerified: 4 };
}

// The search tool echoes the caller's own query; that is input, not disclosure.
for (const [n, t] of all) noCanary(n, t.replace(/"query":"[^"]*"/g, ""));
results.callsChecked = all.length;
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 1));
console.log(JSON.stringify(results, null, 1));
console.log("PASS efficiency security regression: " + Object.keys(results).length + " groups, no disclosure");
