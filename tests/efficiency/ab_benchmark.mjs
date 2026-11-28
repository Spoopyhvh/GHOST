// GHOST 9.2 controlled A/B protocol benchmark (deterministic, no model).
//
// A: Full profile, legacy granular tools, retrieving the information an agent
//    needs for each task (the same facts B returns).
// B: Compact profile, compound tools.
// Both run against identical synthetic fixtures in fresh disposable stores.
// Measured: MCP request count, catalog bytes, wire response bytes, single-copy
// (model-visible) bytes, local latency cold/warm. Quality: facts extracted
// from A's responses must appear in B's response, or be covered by an
// explicit omission marker with a retrieval reference.
//
// Usage: node tests/efficiency/ab_benchmark.mjs [out.json]
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const out = process.argv[2] ?? "dist/v92/ab-protocol.json";
const fx = buildFixture({ prefix: "ghost-ab-" });
const P = fx.ids.native, L = fx.ids.lua, BIG = fx.ids.large, V2 = fx.ids.nativeV2;

async function connect(profile) {
  const c = new Client({ name: "ghost-ab-" + profile, version: "1" });
  await c.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), args: ["--profile", profile], env: fx.env, stderr: "ignore" }));
  return c;
}

function recorder(client) {
  const log = [];
  return {
    log,
    async call(name, args) {
      const t = performance.now();
      const r = await client.callTool({ name, arguments: args });
      const ms = performance.now() - t;
      const text = r.content?.map((c) => c.text ?? "").join("") ?? "";
      const wire = Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: log.length + 1, result: r }));
      log.push({ name, ms, wire, single: Buffer.byteLength(text), error: !!r.isError });
      if (r.isError) throw Error(name + ": " + text);
      return r.structuredContent?.data ?? JSON.parse(text);
    },
  };
}

const hexRange = (from, to) => [from, to];
const est = (b) => Math.ceil(b / 4);

// --- Workflow definitions ---------------------------------------------------
function legacyExplain(project, address) {
  return async (x) => {
    const f = await x.call("ghost_get_function", { project, address });
    const facts = { addresses: [], reasons: [], status: null, evidence: [] };
    const dec = await x.call("ghost_decompile", { project, address });
    const asm = await x.call("ghost_disassemble", { project, address, end: f.end, limit: 256 });
    await x.call("ghost_get_cfg", { project, address });
    await x.call("ghost_get_xrefs", { project, address, direction: "to" });
    await x.call("ghost_get_function_signature", { project, address });
    const diag = await x.call("ghost_get_decompilation_diagnostics", { project, address, limit: 256 });
    const beh = await x.call("ghost_analyze_function_behavior", { project, address });
    const ev = await x.call("ghost_list_evidence", { project });
    facts.addresses = asm.items.map((i) => i.address);
    facts.reasons = [...new Set(diag.items.map((d) => d.reason))];
    facts.status = beh.status;
    facts.evidence = ev.items.filter((e) => BigInt(e.anchor) >= BigInt(f.address) && BigInt(e.anchor) < BigInt(f.end)).map((e) => e.id);
    facts.name = f.name;
    return facts;
  };
}
function checkNativeFacts(facts, text) {
  const miss = [];
  for (const a of facts.addresses) if (!text.includes(`"${a}"`)) miss.push("addr " + a);
  for (const r of facts.reasons) if (!text.includes(r)) miss.push("reason " + r);
  for (const e of facts.evidence) if (!text.includes(e)) miss.push("evidence " + e);
  if (facts.status && !text.includes(`"${facts.status}"`)) miss.push("status");
  if (facts.name && !text.includes(facts.name)) miss.push("name");
  return miss;
}

const workloads = [
  {
    id: 1, name: "Native function explanation",
    A: legacyExplain(P, fx.fns.classify),
    B: async (x) => x.call("ghost_analyze", { project: P, targets: [fx.fns.classify] }),
    check: (facts, b) => checkNativeFacts(facts, JSON.stringify(b)),
  },
  {
    id: 2, name: "Lua function explanation",
    A: async (x) => {
      const list = await x.call("ghost_lua_list_functions", { project: L });
      const f = list.items.find((r) => r.name === "clamp");
      const fn = await x.call("ghost_lua_get_function", { project: L, functionId: f.id });
      const cg = await x.call("ghost_lua_get_call_graph", { project: L, limit: 256 });
      const k = await x.call("ghost_lua_get_constants", { project: L, functionId: f.id });
      await x.call("ghost_lua_get_cfg", { project: L, functionId: f.id });
      const src = await x.call("ghost_lua_get_simplified_source", { project: L, limit: 256 });
      return { params: fn.function.parameters.map((p) => p.name ?? p), callers: cg.items.filter((c) => c.target === f.id).map((c) => c.from),
        consts: k.items.map((c) => c.raw), lines: src.items.filter((l) => l.line >= fn.function.line && l.line <= fn.function.endLine).map((l) => l.text) };
    },
    B: async (x) => x.call("ghost_analyze", { project: L, targets: ["clamp"] }),
    check: (f, b) => {
      const t = JSON.stringify(b);
      return [...f.params.filter((p) => !t.includes(`"${p}"`)).map((p) => "param " + p),
        ...f.callers.filter((c) => !t.includes(`"${c}"`)).map((c) => "caller " + c),
        ...f.consts.filter((c) => !t.includes(JSON.stringify(c))).map((c) => "const " + c),
        ...f.lines.filter((l) => !t.includes(JSON.stringify(l))).map((l) => "line " + l)];
    },
  },
  {
    id: 3, name: "Multi-function analysis (3 functions)", detail: "standard",
    A: async (x) => {
      const all = [];
      for (const a of [fx.fns.classify, fx.fns.helper, fx.fns.dispatch]) all.push(await legacyExplain(P, a)(x));
      return all;
    },
    B: async (x) => x.call("ghost_analyze", { project: P, targets: [fx.fns.classify, fx.fns.helper, fx.fns.dispatch], detail: "standard" }),
    check: (facts, b) => facts.flatMap((f) => checkNativeFacts(f, JSON.stringify(b))),
  },
  {
    id: 4, name: "Binary comparison",
    A: async (x) => {
      const cmp = await x.call("ghost_compare_binaries", { project: P, other: V2 });
      const changed = cmp.changed.items;
      const rv = fx.reports.native, rv2 = fx.reports.nativeV2;
      for (const c of changed) {
        const a = rv.functions.find((f) => f.name === c.name).address, b = rv2.functions.find((f) => f.name === c.name).address;
        await x.call("ghost_get_function_diff", { project: P, address: a, other: V2, otherAddress: b, limit: 256 });
      }
      return { changed: changed.map((c) => c.name), added: cmp.added.items, removed: cmp.removed.items };
    },
    B: async (x) => x.call("ghost_compare", { project: P, other: V2 }),
    check: (f, b) => {
      const t = JSON.stringify(b);
      return [...f.changed, ...f.added, ...f.removed].filter((n) => !t.includes(`"${n}"`));
    },
  },
  {
    id: 5, name: "Dependency tracing (calls from main, depth 2)",
    A: async (x) => {
      const s = await x.call("ghost_search_functions", { project: BIG, query: "main" });
      const main = s.items.find((f) => f.name === "_main");
      const q = await x.call("ghost_knowledge_query", { project: BIG, kind: "function", address: main.address });
      const t = await x.call("ghost_knowledge_trace_dependencies", { project: BIG, node: q.items[0].id, relation: "calls", direction: "outgoing", depth: 2 });
      return { nodes: t.items.map((i) => i.node.address).filter(Boolean) };
    },
    B: async (x) => x.call("ghost_trace", { project: BIG, target: "main", scope: "calls", direction: "forward", depth: 2 }),
    check: (f, b) => f.nodes.filter((a) => !JSON.stringify(b).includes(`"${a}"`)),
  },
  {
    id: 6, name: "Formal proof inspection (ident vs low_only)",
    A: async (x) => {
      const l = await x.call("ghost_get_function_signature", { project: P, address: fx.fns.ident });
      const r = await x.call("ghost_get_function_signature", { project: P, address: fx.fns.lowOnly });
      const p = await x.call("ghost_proof_compare_functions", { project: P, address: fx.fns.ident, other: P, otherAddress: fx.fns.lowOnly,
        leftCarriers: l.inputs.map((i) => i.register ?? i), rightCarriers: r.inputs.map((i) => i.register ?? i), assume: [] });
      return { status: p.status, counterexample: p.counterexample };
    },
    B: async (x) => x.call("ghost_compare", { project: P, address: fx.fns.ident, otherAddress: fx.fns.lowOnly, formal: true }),
    check: (f, b) => {
      const miss = [];
      if (b.formal?.status !== f.status) miss.push("status " + b.formal?.status + " vs " + f.status);
      if (JSON.stringify(b.formal?.counterexample) !== JSON.stringify(f.counterexample)) miss.push("counterexample");
      return miss;
    },
  },
  {
    id: 7, name: "Evidence retrieval (bytes, instructions, SSA, shared record)",
    A: async (x) => {
      const asm = await x.call("ghost_disassemble", { project: P, address: fx.fns.classify, end: "0x20" });
      const bytes = await x.call("ghost_read_bytes", { project: P, address: fx.fns.classify, length: 16 });
      await x.call("ghost_get_ssa", { project: P, address: fx.fns.ident });
      const ev = await x.call("ghost_get_evidence", { project: P, evidenceId: fx.evidence.shared });
      return { bytes: bytes.bytes, asm: asm.items.map((i) => i.bytes), note: ev.note };
    },
    B: async (x) => x.call("ghost_evidence", { project: P, refs: [`ins:${fx.fns.classify}-0x20`, `bytes:${fx.fns.classify}-0x20`, `ssa:${fx.fns.ident}`, "ev:" + fx.evidence.shared] }),
    check: (f, b) => {
      const t = JSON.stringify(b);
      return [f.bytes, ...f.asm, f.note].filter((v) => !t.includes(v));
    },
  },
  {
    id: 8, name: "Investigation restoration",
    A: async (x) => {
      const list = await x.call("ghost_list_investigations", { project: P });
      const rep = await x.call("ghost_get_investigation_report", { project: P, investigationId: list.items[0].id });
      for (const id of new Set(rep.links.items.map((l) => l.evidence))) await x.call("ghost_get_evidence", { project: P, evidenceId: id });
      return { claims: rep.hypotheses.items.map((h) => h.claim), objective: rep.investigation.objective };
    },
    B: async (x) => {
      const list = await x.call("ghost_resume", { project: P });
      return x.call("ghost_resume", { project: P, investigation: list.investigations[0][0] });
    },
    check: (f, b) => [f.objective, ...f.claims].filter((c) => !JSON.stringify(b).includes(c)),
  },
  {
    id: 9, name: "Repeated analysis (workload 1 again)", repeat: 1,
    A: legacyExplain(P, fx.fns.classify),
    B: async (x, state) => x.call("ghost_analyze", { project: P, targets: [fx.fns.classify], known: state.knownDigests ?? [] }),
    // The caller already holds workload 1's result; an unchanged marker (whole
    // or per function) is complete information for a repeat.
    check: (facts, b) => (b.unchanged || b.functions?.every((f) => f.unchanged) ? [] : checkNativeFacts(facts, JSON.stringify(b))),
  },
  {
    id: 10, name: "Larger project navigation (find and explain stage_100)",
    A: async (x) => {
      await x.call("ghost_open_project", { project: BIG });
      await x.call("ghost_get_binary_info", { project: BIG });
      let offset = 0, found = null;
      for (;;) {
        const page = await x.call("ghost_list_functions", { project: BIG, offset, limit: 64 });
        found ??= page.items.find((f) => f.name === "_stage_100");
        if (page.next === null) break;
        offset = page.next;
      }
      return legacyExplain(BIG, found.address)(x);
    },
    B: async (x) => {
      await x.call("ghost_overview", { project: BIG });
      return x.call("ghost_analyze", { project: BIG, targets: ["stage_100"] });
    },
    check: (facts, b) => checkNativeFacts(facts, JSON.stringify(b)),
  },
];

// --- Runner -----------------------------------------------------------------
async function catalog(profile) {
  const c = await connect(profile);
  const { tools } = await c.listTools();
  await c.close();
  const modelFacing = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  return { tools: tools.length, bytes: Buffer.byteLength(JSON.stringify(tools)),
    modelFacingBytes: Buffer.byteLength(JSON.stringify(modelFacing)), estTokens: est(Buffer.byteLength(JSON.stringify(modelFacing))) };
}

function sum(log) {
  return { requests: log.length, wireBytes: log.reduce((s, r) => s + r.wire, 0), singleCopyBytes: log.reduce((s, r) => s + r.single, 0),
    ms: Math.round(log.reduce((s, r) => s + r.ms, 0) * 10) / 10, errors: log.filter((r) => r.error).length };
}

const results = { generated: new Date().toISOString(), host: process.platform + "-" + process.arch, fixtures: "synthetic (tests/efficiency/fixture.mjs)",
  catalogs: { full: await catalog("full"), standard: await catalog("standard"), compact: await catalog("compact") }, workloads: [] };

// Cold: fresh servers, empty analysis cache. Warm: a second pass on the same
// servers, then a new Compact server reusing the persisted cache.
async function pass(label, a, b, state) {
  const rows = [];
  for (const w of workloads) {
    const ra = recorder(a), rb = recorder(b);
    const facts = await w.A(ra);
    const bres = await w.B(rb, state);
    if (w.id === 1 && label === "cold") state.knownDigests = [bres.digest, ...bres.functions.map((f) => f.d)];
    const missing = w.check(facts, bres);
    const text = JSON.stringify(bres);
    const omissions = (text.match(/"omitted":/g) ?? []).length;
    rows.push({ id: w.id, name: w.name, A: sum(ra.log), B: sum(rb.log), bDetail: w.detail ?? "brief", unchanged: !!bres.unchanged,
      quality: { factsMissing: missing, omissionMarkers: omissions, truncatedFlag: !!bres.truncated } });
  }
  return rows;
}

const clear = () => fx.admin("cache-clear");
try { clear(); } catch {}
let a = await connect("full"), b = await connect("compact");
const state = {};
const cold = await pass("cold", a, b, state);
const warm = await pass("warm-same-session", a, b, state);
await b.close();
b = await connect("compact");
const warmNew = await pass("warm-new-session", a, b, state);
await a.close();
await b.close();

for (const [i, w] of workloads.entries()) {
  const c = cold[i], h = warm[i], n = warmNew[i];
  const reduction = (x, y) => (x ? Math.round((1 - y / x) * 1000) / 10 : null);
  results.workloads.push({ id: w.id, name: w.name, bDetail: c.bDetail,
    A: { requests: c.A.requests, singleCopyBytes: c.A.singleCopyBytes, wireBytes: c.A.wireBytes, estTokens: est(c.A.singleCopyBytes), coldMs: c.A.ms, warmMs: h.A.ms },
    B: { requests: c.B.requests, singleCopyBytes: c.B.singleCopyBytes, wireBytes: c.B.wireBytes, estTokens: est(c.B.singleCopyBytes), coldMs: c.B.ms, warmMs: h.B.ms, warmNewSessionMs: n.B.ms,
      unchangedOnRepeat: h.unchanged },
    requestReductionPct: reduction(c.A.requests, c.B.requests),
    responseTokenReductionPct: reduction(c.A.singleCopyBytes, c.B.singleCopyBytes),
    wireReductionPct: reduction(c.A.wireBytes, c.B.wireBytes),
    quality: c.quality });
}
const tot = (k, side) => results.workloads.reduce((s, w) => s + w[side][k], 0);
results.totals = {
  A: { requests: tot("requests", "A"), singleCopyBytes: tot("singleCopyBytes", "A"), estTokens: est(tot("singleCopyBytes", "A")), coldMs: Math.round(tot("coldMs", "A")) },
  B: { requests: tot("requests", "B"), singleCopyBytes: tot("singleCopyBytes", "B"), estTokens: est(tot("singleCopyBytes", "B")), coldMs: Math.round(tot("coldMs", "B")), warmNewSessionMs: Math.round(tot("warmNewSessionMs", "B")) },
};
results.totals.requestReductionPct = Math.round((1 - results.totals.B.requests / results.totals.A.requests) * 1000) / 10;
results.totals.responseTokenReductionPct = Math.round((1 - results.totals.B.singleCopyBytes / results.totals.A.singleCopyBytes) * 1000) / 10;
results.qualityFailures = results.workloads.filter((w) => w.quality.factsMissing.length).map((w) => ({ id: w.id, missing: w.quality.factsMissing.slice(0, 12) }));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 1));
console.table(results.workloads.map((w) => ({ id: w.id, A_req: w.A.requests, B_req: w.B.requests, A_tok: w.A.estTokens, B_tok: w.B.estTokens,
  "req-%": w.requestReductionPct, "tok-%": w.responseTokenReductionPct, A_ms: w.A.coldMs, B_cold: w.B.coldMs, B_warm: w.B.warmNewSessionMs, missing: w.quality.factsMissing.length })));
console.log(JSON.stringify({ catalogs: results.catalogs, totals: results.totals, qualityFailures: results.qualityFailures }, null, 1));
if (process.env.GHOST_AB_STRICT === "1") assert.equal(results.qualityFailures.length, 0, "B lost facts that A delivered");
