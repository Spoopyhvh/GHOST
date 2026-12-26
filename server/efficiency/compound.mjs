import { requireSameEngine } from "../engine-revision.mjs";
import {partialResult,recoveredLines} from "../partial-result.mjs";
import {fileURLToPath as pathFromURL} from "node:url";
import {scalarFieldAccess} from "../../Sources/GhostIntelligence/layout.mjs";
import {jniNavigation} from "../jni.mjs";
import {fieldOrigin} from "../field-origin.mjs";
import {luaFieldTrace} from "./lua-field-trace.mjs";
import { validateSSA } from "../../Sources/GhostIntelligence/validate-ssa.mjs";
import { objectLayout } from "../../Sources/GhostIntelligence/layout.mjs";
import { stackAliases } from "../../Sources/GhostIntelligence/stack-ranges.mjs";
// GHOST 9.2 compound MCP tools.
//
// Each tool runs inside one analysis worker against one loaded snapshot and
// coordinates existing GhostCore, GhostIntelligence, GhostLua, evidence and
// GhostProof code paths deterministically. Results separate direct engine
// observations, heuristic findings, user annotations, analyst conclusions and
// formal results. Nothing here infers semantics the engines did not report.
//
// Every result lists the projects, evidence records and investigations it
// draws on in `__access`. The primary thread re-checks each of them against
// current approval and sharing immediately before delivery and removes the
// field; a cache hit takes the same path as a fresh computation.
import {
  Legend, bounded, canonical, detailBudgets, digestOf, estimateTokens,
  hex, immediates, indexOf, parseRef, refPattern, revisionId, sha256,
} from "./common.mjs";
import { cached, cacheKey } from "./cache.mjs";
import { hasUnverifiedSwitch, signatureEvidence } from "../../Sources/GhostIntelligence/signatures.mjs";
import { typeConstraints } from "../../Sources/GhostIntelligence/types.mjs";
import { analyzeBehavior, memoryDependencies } from "../../Sources/GhostIntelligence/behavior.mjs";
import { flowGraph, traceFlow } from "../../Sources/GhostIntelligence/flow.mjs";
import { getEvidence, investigationReport, getInvestigationCheckpoint, listInvestigations, listEvidence } from "../evidence.mjs";
import { diffIntervals } from "../diff.mjs";

export const compoundNames = ["overview", "analyze", "search", "trace", "compare", "evidence", "resume", "batch"];
const maxTargets = 8;
const maxBatchOps = 16;
const batchDeadlineMs = 7000;

// ---------------------------------------------------------------------------
// Request context helpers
// ---------------------------------------------------------------------------
function projectRow(db, id) {
  const row = db
    .prepare(
      "SELECT id,name,source_hash AS sourceHash,report_revision AS revision," +
        " CASE WHEN json_valid(info) THEN json_extract(info,'$.engineRevision') END AS engine" +
        " FROM projects WHERE approved=1 AND id=?",
    )
    .get(id);
  if (!row) throw Error("Project unavailable or access revoked");
  return { ...row };
}

function notesDigest(db, project) {
  const rows = db.prepare("SELECT address,kind,text FROM notes WHERE project=? ORDER BY address,kind").all(project);
  return rows.length ? sha256(canonical(rows.map((r) => [r.address, r.kind, r.text]))).slice(0, 16) : "none";
}

function names(db, project) {
  return new Map(
    db.prepare("SELECT address,text FROM notes WHERE project=? AND kind='name'").all(project).map((n) => [n.address, n.text]),
  );
}

function settingsOf(db) {
  const get = (key, fallback) => db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value ?? fallback;
  return { detail: ["brief", "standard", "detailed"][get("response-detail", 0)] ?? "brief",
    cacheLimit: get("cache-limit-mib", 256), cacheEnabled: get("cache-enabled", 1) === 1 };
}

class Context {
  constructor(deps, args, meta) {
    Object.assign(this, deps);
    this.meta = meta;
    this.settings = settingsOf(deps.db);
    this.detail = args.detail ?? this.settings.detail;
    this.budget = detailBudgets[this.detail];
    this.access = { projects: new Set(), evidence: new Set(), investigations: new Set() };
    this.rows = new Map();
    this.memo = new Map();
    this.started = Date.now();
  }
  project(id) {
    if (!this.rows.has(id)) {
      this.rows.set(id, projectRow(this.db, id));
      this.access.projects.add(id);
    }
    return this.rows.get(id);
  }
  report(id) {
    this.project(id);
    return this.load(id);
  }
  rev(id) {
    const p = this.project(id);
    return revisionId(id, p.revision, p.engine);
  }
  // Content-addressed computation shared across a request and across sessions.
  cache(kind, id, config, compute, deps = []) {
    const p = this.project(id);
    const key = cacheKey({ kind, project: id, source: p.sourceHash, revision: p.revision, engine: p.engine ?? "legacy",
      config, deps: deps.map((d) => { const q = this.project(d); return [d, q.sourceHash, q.revision, q.engine]; }) });
    if (this.memo.has(key)) {
      this.meta.deduplicated = (this.meta.deduplicated ?? 0) + 1;
      return structuredClone(this.memo.get(key));
    }
    const { value } = cached({ dir: this.storeDir, key, kind, project: id, limitMiB: this.settings.cacheLimit,
      enabled: this.settings.cacheEnabled, meta: this.meta }, compute);
    this.memo.set(key, value);
    return structuredClone(value);
  }
  shareEvidence(project, id) { this.access.evidence.add(project + "/" + id); }
  shareInvestigation(project, id) { this.access.investigations.add(project + "/" + id); }
  finish(result) {
    result.__access = {
      projects: [...this.access.projects],
      evidence: [...this.access.evidence].map((k) => k.split("/")),
      investigations: [...this.access.investigations].map((k) => k.split("/")),
    };
    return result;
  }
}

// Serialize with the response digest, then enforce the detail budget.
function seal(ctx, result, known = []) {
  const { __access, ...body } = result;
  // Plain data only: results cross a worker boundary by structured clone.
  if (body.legend instanceof Legend) {
    if (body.legend.size) body.legend = body.legend.toJSON();
    else delete body.legend;
  }
  body.detail = ctx.detail;
  const digest = digestOf(body);
  if (known.includes(digest)) {
    return ctx.finish({ format: "ghost-compact/1", unchanged: true, digest, ...(body.rev ? { rev: body.rev } : {}),
      note: "Identical to a result you already hold; current authorization was re-checked." });
  }
  body.digest = digest;
  const out = fit(body, ctx.budget);
  out.size = { bytes: Buffer.byteLength(JSON.stringify(out)), budget: ctx.budget };
  out.size.estTokens = estimateTokens(out.size.bytes);
  return ctx.finish(out);
}

// Lists that may be shortened, in order of what is shed first. Essential
// fields (status, limitations, warnings, diagnostics codes, access notes) are
// never in this set.
const sheddable = ["asm", "ir", "ssa", "pseudo", "behavior", "memory", "callers", "calls", "consts",
  "strings", "notes", "changed", "added", "removed", "rows", "nodes", "edges", "imports", "exports", "hits",
  "lines", "sample", "source", "libraries", "sections"];
function fit(body, budget) {
  const size = () => Buffer.byteLength(JSON.stringify(body));
  if (size() <= budget) return body;
  body.truncated = true;
  // Halve the longest sheddable list anywhere in the result until it fits.
  for (let round = 0; round < 64 && size() > budget; round++) {
    let best = null;
    const visit = (node, depth) => {
      if (!node || typeof node !== "object" || depth > 6) return;
      for (const [k, v] of Object.entries(node)) {
        if (Array.isArray(v) && sheddable.includes(k)) {
          const real = v.filter((x) => !(x && typeof x === "object" && "omitted" in x));
          const bytes = JSON.stringify(v).length;
          if (real.length > 1 && (!best || bytes > best.bytes)) best = { node, k, real, v, bytes };
        }
        if (v && typeof v === "object") visit(v, depth + 1);
      }
    };
    visit(body, 0);
    if (!best) break;
    const marker = best.v.find((x) => x && typeof x === "object" && "omitted" in x);
    const keep = Math.max(1, Math.floor(best.real.length / 2));
    const omitted = best.real.length - keep + (marker?.omitted ?? 0);
    best.node[best.k] = [...best.real.slice(0, keep), { omitted, ...(marker?.ref ? { ref: marker.ref } : {}) }];
    if (best.k === "rows" && ["abi-carrier-evidence", "object-access-layout", "type-constraints", "stack-aliases", "reaching-stores", "integer-expressions"].includes(best.node.kind))
      best.node.next = best.node.offset + keep;
  }
  if (size() > budget)
    body.warning = "Essential findings exceed the requested detail budget and were kept intact.";
  return body;
}

// ---------------------------------------------------------------------------
// Native function analysis core (detail-independent, cached)
// ---------------------------------------------------------------------------
// Earlier cached summaries and search tags could treat candidate cases as evidence.
const nativeFunctionCache = "native-fn-leaf7";
function nativeCore(report, f) {
  const ix = indexOf(report);
  const s = f.semantic ?? { status: "legacy", limitations: ["Snapshot predates whole-function analysis; re-import locally."] };
  const ins = ix.instructionsIn(f.address, f.end, 4096);
  const behavior = (() => { try { return analyzeBehavior(report, f, "overview"); } catch { return null; } })();
  const memory = (() => { try { return memoryDependencies(report, f); } catch { return null; } })();
  const groups = new Map();
  for (const d of s.diagnostics ?? []) {
    const g = groups.get(d.reason) ?? { reason: d.reason, count: 0, at: [] };
    g.count++;
    if (g.at.length < 6) g.at.push(d.address);
    groups.set(d.reason, g);
  }
  const callTargets = (ix.callsFrom.get(f.address) ?? []).map((x) => ({ at: x.from, to: x.to,
    name: ix.fnByAddr.get(x.to)?.name ?? null }));
  const callers = (ix.callersOf.get(f.address) ?? []).map((x) => ({ at: x.from, fn: x.caller,
    name: ix.fnByAddr.get(x.caller)?.name ?? null }));
  const indirect = ins.filter((i) => i.resolution === "unresolved indirect operand")
    .map((i) => [i.address, i.mnemonic + " " + i.operands]);
  const reachable = (s.ir ?? []).filter((i) => i.reachable);
  const modeledReturn = s.status === "modeled" && reachable.some((i) => i.op === "return");
  return {
    address: f.address, end: f.end, name: f.name, demangled: f.demangledName ?? null,
    status: s.status, start: { provenance: f.provenance, confidence: f.confidence },
    bytes: Number(BigInt(f.end) - BigInt(f.address)), instructions: ins.length, sha256: f.sha256,
    normalized: s.normalizedDigest ?? null,
    signature: hasUnverifiedSwitch(f) ? { inputs: [], valueBits: null, projection: null } :
      { inputs: s.inputs ?? [], valueBits: s.valueBits ?? null,
      projection: modeledReturn ? (s.valueBits === 64 ? "full 64-bit return reconstructed" : "low 32 bits of the return register reconstructed (upper bits not described)") : null },
    cfg: { blocks: f.cfg?.nodes?.length ?? 0, edges: f.cfg?.edges?.length ?? 0,
      loops: (s.loops ?? []).length, complexity: behavior?.metrics?.directBranchComplexity ?? null },
    calls: callTargets, callers, indirect,
    consts: immediates(ins),
    diagnostics: [...groups.values()],
    limitations: s.limitations ?? [], assumptions: behavior?.assumptions ?? [],
    counts: behavior?.counts ?? null, effects: behavior?.effects ?? null,
    behavior: (behavior?.items ?? []).map((x) => [x.address, x.kind, x.operation ?? x.detail ?? null, x.width ?? null]),
    memory: (memory?.items ?? []).map((x) => [x.address, x.kind, x.slot ?? x.target ?? x.operation ?? null, x.confidence]),
    firstBlocker:partialResult(report,f),
    projection:f.integerLeafProjection,
    pseudoKind: recoveredLines(f) ? "recovered source" : s.status === "modeled" ? "modeled" : "block-local",
    pseudo: (recoveredLines(f) ?? (s.status === "modeled" ? s.lines : f.pseudocode ?? [])).map((l) => [l.address, l.text]),
    asm: ins.map((i) => [i.address, (i.mnemonic + " " + (i.operands ?? "")).trim()]),
    irOps: reachable.length, opaque: reachable.filter((i) => i.op === "opaque").length, ssa: (s.ssa ?? []).length,
  };
}

function resolveNative(report, ctx, project, target) {
  const ix = indexOf(report);
  if (/^0x[0-9a-fA-F]{1,16}$/.test(target)) {
    const exact = ix.fnByAddr.get(hex(target));
    if (exact) return exact;
    const inside = ix.containing(target);
    if (inside) return inside;
    throw Error("No function contains " + target);
  }
  const renamed = names(ctx.db, project);
  const lower = target.toLowerCase();
  const candidates = report.functions.filter((f) => [f.name, f.demangledName, renamed.get(f.address)]
    .some((n) => n && (n === target || n === "_" + target || n.toLowerCase() === lower)));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length > 1) throw Error(`Ambiguous function name ${target}: ${candidates.slice(0, 4).map((f) => f.address).join(", ")}`);
  const partial = report.functions.filter((f) => [f.name, f.demangledName, renamed.get(f.address)]
    .some((n) => n && n.toLowerCase().includes(lower)));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) throw Error(`Ambiguous function name ${target}: ${partial.slice(0, 4).map((f) => f.name + "@" + f.address).join(", ")}`);
  throw Error("Unknown function " + target);
}

function annotationsIn(db, project, start, end) {
  const s = BigInt(start), e = BigInt(end);
  return db.prepare("SELECT address,kind,text FROM notes WHERE project=?").all(project)
    .filter((n) => { try { const v = BigInt(n.address); return v >= s && v < e; } catch { return false; } })
    .map((n) => [n.address, n.kind, n.text]);
}

// Shared evidence anchored inside [start,end) and analyst hypotheses linked to it.
function evidenceIn(ctx, project, start, end) {
  const s = BigInt(start), e = BigInt(end);
  const page = listEvidence(ctx.db, project, { sharedOnly: true, offset: 0, limit: 128 });
  const hits = page.items.filter((r) => { try { const v = BigInt(r.anchor); return v >= s && v < e; } catch { return false; } });
  for (const r of hits) ctx.shareEvidence(project, r.id);
  return hits.map((r) => ({ ref: "ev:" + r.id, at: r.anchor, note: r.note, author: r.author, rev: r.revision,
    stale: r.reportRevision !== ctx.project(project).revision }));
}

function renderNative(ctx, project, core, share, legend) {
  const lv = { brief: { asm: 24, pseudo: 12, list: 8, beh: 0 }, standard: { asm: 96, pseudo: 48, list: 24, beh: 32 },
    detailed: { asm: 512, pseudo: 512, list: 128, beh: 256 } }[ctx.detail];
  const scale = (n) => Math.max(4, Math.floor(n * share));
  const a = core.address;
  const renamed = names(ctx.db, project).get(a);
  const engine = [];
  if (core.signature.projection) engine.push(`return value: ${core.signature.projection}`);
  if (core.calls.length) engine.push(`${core.calls.length} direct call site(s)`);
  if (core.indirect.length) engine.push(`${core.indirect.length} unresolved indirect transfer(s)`);
  if (core.cfg.loops) engine.push(`${core.cfg.loops} natural loop(s)`);
  if (!core.callers.length) engine.push("no direct callers observed in this snapshot");
  const heur = [];
  if (core.start.confidence && core.start.confidence !== "exact")
    heur.push(`function start from ${core.start.provenance} (${core.start.confidence})`);
  const out = {
    id: "fn:" + a, name: renamed ?? core.name, ...(renamed ? { originalName: core.name } : {}),
    range: `${a}-${core.end}`, status: core.status, bytes: core.bytes, instructions: core.instructions,
    sig: core.signature, cfg: core.cfg,
    engine, ...(heur.length ? { heur } : {}),
    calls: bounded(core.calls.map((c) => [c.at, c.to, c.name]), scale(lv.list), "xref:" + a),
    callers: bounded(core.callers.map((c) => [c.at, c.fn, c.name]), scale(lv.list), "xref:" + a),
    ...(core.indirect.length ? { indirect: bounded(core.indirect, scale(lv.list), "ins:" + a + "-" + core.end) } : {}),
    consts: bounded(core.consts.map((c) => [c.value, c.at]), scale(lv.list), "ins:" + a + "-" + core.end),
    unsup: core.diagnostics.map((d) => [legend.code(d.reason), d.count, d.at.slice(0, 3)]),
    limits: legend.codes([...core.limitations, ...(ctx.detail === "brief" ? [] : core.assumptions)]),
  };
  if(core.projection)out.recoveredProjection=core.projection;
  if(core.firstBlocker){
    const argv=[process.execPath,pathFromURL(new URL("../admin.mjs",import.meta.url)),"replay-blocker",project,a];
    const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
    const registry=process.env.GHOST_STORE ? "GHOST_STORE="+quote(process.env.GHOST_STORE)+" " : "";
    out.firstBlocker={...core.firstBlocker,replayCommand:registry+argv.map(quote).join(" ")};
  }
  if (core.counts) out.counts = core.counts;
  if (core.effects) out.effects = core.effects.status;
  const notes = annotationsIn(ctx.db, project, a, core.end);
  if (notes.length) out.notes = bounded(notes, scale(lv.list));
  const ev = evidenceIn(ctx, project, a, core.end);
  if (ev.length) out.ev = ev;
  out.pseudoKind = core.pseudoKind;
  if (core.pseudoKind !== "block-local" || ctx.detail !== "brief")
    out.pseudo = bounded(core.pseudo, scale(lv.pseudo), "pseudo:" + a);
  out.asm = bounded(core.asm, scale(lv.asm), "ins:" + a + "-" + core.end);
  if (lv.beh) {
    out.behavior = bounded(core.behavior, scale(lv.beh), "fn:" + a);
    if (core.memory.length) out.memory = bounded(core.memory, scale(lv.beh), "fn:" + a);
  }
  out.ir = { ops: core.irOps, opaque: core.opaque, ssa: core.ssa, ref: "ir:" + a + "-" + core.end };
  out.more = ["pseudo:" + a, "ssa:" + a, "cfg:" + a, "diag:" + a, "bytes:" + a + "-" + core.end];
  out.d = digestOf(out);
  return out;
}

// ---------------------------------------------------------------------------
// Lua function analysis core
// ---------------------------------------------------------------------------
function luaOf(report) {
  if (!report.lua) throw Error("Choose an approved Lua project");
  return report.lua;
}
function luaCore(report, fid) {
  const L = luaOf(report);
  const f = L.functions.find((x) => x.id === fid);
  if (!f) throw Error("Unknown Lua function " + fid);
  const lines = (L.originalSource ?? "").split(/\r\n|\n\r|[\r\n]/);
  const span = f.line && f.endLine ? lines.slice(f.line - 1, f.endLine).map((t, i) => [f.line + i, t]) : [];
  const calls = (L.callGraph ?? []).filter((c) => c.from === fid).map((c) => [c.line ?? c.pc, c.name ?? c.kind, c.target ?? c.to, c.confidence]);
  const callers = (L.callGraph ?? []).filter((c) => (c.target ?? c.to) === fid).map((c) => [c.line ?? c.pc, c.from, c.name ?? c.kind]);
  const consts = (f.constants ?? (L.constants ?? []).filter((c) => c.function === fid)).map((c) => [c.raw ?? c.value, c.line ?? c.offset, c.kind ?? c.type]);
  const globals = [...new Set((L.xrefs ?? []).filter((x) => x.function === fid && x.kind === "global").map((x) => x.name))];
  const transforms = (L.transformations ?? []).filter((t) => (t.line ?? 0) >= (f.line ?? 0) && (t.line ?? 0) <= (f.endLine ?? 0));
  return {
    id: fid, name: f.name, kind: f.kind, parent: f.parent, params: f.parameters ?? [], vararg: !!(f.vararg ?? f.variadic),
    lines: f.line ? `L${f.line}-L${f.endLine}` : null, upvalues: (f.upvalues ?? []).map((u) => u.name ?? u),
    cfg: { nodes: f.cfg?.nodes?.length ?? 0, edges: f.cfg?.edges?.length ?? 0,
      unreachable: (f.cfg?.nodes ?? []).filter((n) => n.reachable === false).length },
    calls, callers, consts, globals, transforms: transforms.map((t) => [t.line, t.kind ?? t.rule ?? null, t.justification ?? null]),
    source: span, bytecode: Array.isArray(f.instructions) ? f.instructions.length : null,
    limitations: L.info?.limitations ?? [],
    effectSummary: f.effects ? { classification:f.effects.classification,kinds:f.effects.kinds } : null,
    hasRelations: !!L.relations,
    recovery: f.reconstruction ? { status: f.reconstruction.status, reason: f.reconstruction.reason, model: f.reconstruction.model,
      preview: f.reconstruction.lines?.slice(0,4).map(l => l.text.split("\n",1)[0].slice(0,128)) } : null,
    pseudo: (f.pseudocode?.lines ?? []).map((l) => [l.pc ?? l.line ?? null, l.text]),
  };
}
function renderLua(ctx, core, share, legend) {
  const lv = { brief: { src: 30, list: 8 }, standard: { src: 120, list: 24 }, detailed: { src: 600, list: 128 } }[ctx.detail];
  const scale = (n) => Math.max(4, Math.floor(n * share));
  const out = {
    id: "lua:" + core.id, name: core.name, kind: core.kind, lines: core.lines, params: core.params,
    ...(core.vararg ? { vararg: true } : {}), ...(core.upvalues.length ? { upvalues: core.upvalues } : {}),
    cfg: core.cfg,
    calls: bounded(core.calls, scale(lv.list), "lua:" + core.id),
    callers: bounded(core.callers, scale(lv.list), "lua:" + core.id),
    consts: bounded(core.consts, scale(lv.list), "luaconst:" + core.id),
    ...(core.globals.length ? { globals: core.globals } : {}),
    ...(core.transforms.length ? { transforms: core.transforms } : {}),
    engine: [`${core.calls.length} call site(s): ${core.calls.filter((c) => c[3] === "unresolved").length} unresolved`],
    heur: core.calls.some((c) => c[3] === "lexical candidate") ? ["call targets marked 'lexical candidate' are resolved by lexical scope only"] : [],
    limits: legend.codes(core.limitations ?? []),
  };
  if (core.bytecode !== null) {
    out.bytecode = core.bytecode;
    if (core.effectSummary) out.effects = {...core.effectSummary, ref:"luaeffect:"+core.id};
    if (core.recovery) out.reconstruction = { ...core.recovery, ref: "luasource:" + core.id };
    out.pseudo = bounded(core.pseudo, scale(lv.src), "luaop:" + core.id);
  }
  if (core.source.length) out.source = bounded(core.source, scale(lv.src), "src:" + core.lines.replace("-", "-"));
  out.more = ["luacfg:" + core.id, "luaconst:" + core.id];
  if (core.hasRelations) out.more.push("luarel:" + core.id);
  out.d = digestOf(out);
  return out;
}

// ---------------------------------------------------------------------------
// Function directory: lets warm requests resolve targets without parsing the
// report. Renamed names come from notes at request time, not from the cache.
// ---------------------------------------------------------------------------
function directory(ctx, id) {
  return ctx.cache("directory", id, {}, () => {
    const report = ctx.report(id);
    if (report.lua) return { kind: "lua", rows: report.lua.functions.map((f) => [f.id, f.name ?? null]) };
    return { kind: "native", rows: report.functions.map((f) => [f.address, f.end, f.name, f.demangledName ?? null]) };
  });
}
function resolveFromDirectory(ctx, project, dir, target) {
  if (dir.kind === "lua") {
    if (/^f[0-9]{1,8}$/.test(target)) {
      if (!dir.rows.some((r) => r[0] === target)) throw Error("Unknown Lua function " + target);
      return target;
    }
    const hits = dir.rows.filter(([, n]) => n === target || n?.endsWith("." + target) || n?.endsWith(":" + target));
    if (hits.length === 1) return hits[0][0];
    if (hits.length > 1) throw Error(`Ambiguous Lua function ${target}: ${hits.map((h) => h[0]).join(", ")}`);
    throw Error("Unknown Lua function " + target);
  }
  if (/^0x[0-9a-fA-F]{1,16}$/.test(target)) {
    const v = BigInt(target);
    const exact = dir.rows.find((r) => BigInt(r[0]) === v);
    if (exact) return exact[0];
    const inside = dir.rows.filter((r) => BigInt(r[0]) <= v && v < BigInt(r[1])).sort((x, y) => (BigInt(y[0]) > BigInt(x[0]) ? 1 : -1))[0];
    if (inside) return inside[0];
    throw Error("No function contains " + target);
  }
  const renamed = names(ctx.db, project);
  const lower = target.toLowerCase();
  const labels = (r) => [r[2], r[3], renamed.get(r[0])];
  const exact = dir.rows.filter((r) => labels(r).some((n) => n && (n === target || n === "_" + target || n.toLowerCase() === lower)));
  if (exact.length === 1) return exact[0][0];
  if (exact.length > 1) throw Error(`Ambiguous function name ${target}: ${exact.slice(0, 4).map((r) => r[0]).join(", ")}`);
  const partial = dir.rows.filter((r) => labels(r).some((n) => n && n.toLowerCase().includes(lower)));
  if (partial.length === 1) return partial[0][0];
  if (partial.length > 1) throw Error(`Ambiguous function name ${target}: ${partial.slice(0, 4).map((r) => r[2] + "@" + r[0]).join(", ")}`);
  throw Error("Unknown function " + target);
}
// Direct call adjacency for call traces, cached per snapshot.
function callGraph(ctx, id) {
  return ctx.cache("callgraph", id, {}, () => {
    const report = ctx.report(id);
    const ix = indexOf(report);
    const out = {}, inn = {}, label = {};
    for (const [a, list] of ix.callsFrom) out[a] = list.map((x) => [x.to, x.from]);
    for (const [a, list] of ix.callersOf) inn[a] = list.map((x) => [x.caller, x.from]);
    for (const f of report.functions) label[f.address] = f.name;
    return { out, inn, label };
  });
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
function overview(ctx, a) {
  if (!a.project) {
    const rows = ctx.db.prepare(
      "SELECT id,name,CASE WHEN json_valid(info) THEN json_extract(info,'$.format') END AS format," +
      " CASE WHEN json_valid(info) THEN json_extract(info,'$.architecture') END AS arch" +
      " FROM projects WHERE approved=1 ORDER BY name,id LIMIT 65").all();
    for (const r of rows) ctx.access.projects.add(r.id);
    return seal(ctx, { format: "ghost-compact/1", tool: "overview",
      projects: bounded(rows.slice(0, 64).map((r) => [r.id, r.name, r.format ?? "lua/other", r.arch ?? null]), 64),
      ...(rows.length > 64 ? { warning: "More than 64 approved projects; narrow with ghost_search." } : {}),
      hint: "Pass project for a summary." }, a.known);
  }
  const p = ctx.project(a.project);
  const legend = new Legend();
  const core = ctx.cache("overview", a.project, {}, () => {
    const report = ctx.report(a.project);
    if (report.lua) {
      const L = report.lua;
      return { kind: "lua", info: { dialect: L.info.parserDialect ?? null, version: L.info.version ?? null, sourceKind: L.info.kind,
        ...(L.info.virtualRecovery ? {virtualRecovery:L.info.virtualRecovery} : {}),
        bytes: L.info.size ?? null, status: L.info.status ?? null }, limitations: L.info.limitations ?? [],
        functions: L.functions.map((f) => [f.id, f.name, f.line ? `L${f.line}-L${f.endLine}` : null, (f.parameters ?? []).length]),
        calls: (L.callGraph ?? []).length, unresolvedCalls: (L.callGraph ?? []).filter((c) => !c.target).length,
        externals: [...new Set((L.callGraph ?? []).filter((c) => !c.target).map((c) => c.name))].slice(0, 32),
        constants: (L.constants ?? []).length, diagnostics: (L.diagnostics ?? []).length, transformations: (L.transformations ?? []).length };
    }
    const fns = report.functions ?? [];
    const status = {};
    for (const f of fns) status[f.semantic?.status ?? "legacy"] = (status[f.semantic?.status ?? "legacy"] ?? 0) + 1;
    const ix = indexOf(report);
    const significant = fns.map((f) => ({ f, callers: (ix.callersOf.get(f.address) ?? []).length,
      size: Number(BigInt(f.end) - BigInt(f.address)), named: !f.name.startsWith("sub_") }))
      .sort((x, y) => (y.f.address === report.info.entry) - (x.f.address === report.info.entry) ||
        y.callers - x.callers || y.named - x.named || y.size - x.size || (x.f.address < y.f.address ? -1 : 1))
      .slice(0, 64).map((x) => [x.f.address, x.f.name, x.size, x.callers, x.f.semantic?.status ?? "legacy"]);
    const imports = (report.symbols ?? []).filter((s) => s.kind === "import").map((s) => s.name);
    const exports = (report.symbols ?? []).filter((s) => s.kind === "export").map((s) => s.name);
    return { kind: "native", info: { format: report.info.format, arch: report.info.architecture, abi: report.info.abiHint ?? null,
      entry: report.info.entry ?? null, uuid: report.info.uuid ?? null, decoder: report.info.decoder,
      budget: report.info.instructionBudget ?? 32768, truncated: !!report.info.instructionLimitReached },
      counts: { functions: fns.length, instructions: (report.instructions ?? []).length, sections: (report.sections ?? []).length,
        strings: (report.strings ?? []).length, symbols: (report.symbols ?? []).length, xrefs: (report.xrefs ?? []).length,
        calls: (report.xrefs ?? []).filter((x) => x.kind === "call").length },
      coverage: status,
      sections: (report.sections ?? []).filter((s) => s.code).map((s) => [s.name, s.address, s.size]),
      libraries: (report.libraries ?? []).map((l) => l.name ?? l),
      imports, exports, significant,
      sample: (report.strings ?? []).slice(0, 48).map((s) => [s.address, s.text.slice(0, 80)]) };
  });
  const lv = { brief: 12, standard: 48, detailed: 256 }[ctx.detail];
  const evCount = ctx.db.prepare("SELECT count(*) AS n FROM evidence_records WHERE project=? AND shared=1").get(a.project).n;
  const invCount = ctx.db.prepare("SELECT count(*) AS n FROM investigations WHERE project=? AND shared=1").get(a.project).n;
  const renamed = names(ctx.db, a.project);
  const body = { format: "ghost-compact/1", tool: "overview", rev: ctx.rev(a.project), name: p.name, kind: core.kind };
  if (core.kind === "lua") {
    Object.assign(body, { info: core.info, functions: bounded(core.functions, lv, "lua:f0"), calls: core.calls,
      unresolvedCalls: core.unresolvedCalls, externals: bounded(core.externals, lv), constants: core.constants,
      diagnostics: core.diagnostics, transformations: core.transformations, limits: legend.codes(core.limitations) });
  } else {
    Object.assign(body, { info: core.info, counts: core.counts, coverage: core.coverage, sections: bounded(core.sections, lv),
      libraries: bounded(core.libraries, lv),
      imports: bounded(core.imports, lv), exports: bounded(core.exports, lv),
      functions: bounded(core.significant.map(([addr, name, ...rest]) => [addr, renamed.get(addr) ?? name, ...rest]), lv),
      functionsKey: "[address,name,bytes,directCallers,status]",
      ...(core.sample.length ? { sample: bounded(core.sample, Math.min(lv, 16)) } : {}),
      limits: legend.codes([
        ...(core.info.truncated ? ["Linear decoding stopped at the instruction budget; later code is absent."] : []),
        "Whole-function models cover integer register and confined stack operations; 'partial' functions carry unsupported-instruction diagnostics.",
      ]) });
  }
  body.shared = { evidence: evCount, investigations: invCount };
  body.legend = legend;
  return seal(ctx, body, a.known);
}

function analyze(ctx, a) {
  const dir = directory(ctx, a.project);
  const targets = [...new Set(a.targets)].slice(0, maxTargets);
  const legend = new Legend();
  const share = 1 / Math.max(1, Math.sqrt(targets.length));
  const known = new Set(a.known ?? []);
  const items = [];
  const errors = [];
  for (const t of targets) {
    try {
      // The report is parsed only when a function's analysis is not cached.
      if (dir.kind === "lua") {
        const fid = resolveFromDirectory(ctx, a.project, dir, t);
        const core = ctx.cache("lua-fn-eclipse3", a.project, { fid }, () => luaCore(ctx.report(a.project), fid));
        items.push(renderLua(ctx, core, share, legend));
      } else {
        const address = resolveFromDirectory(ctx, a.project, dir, t);
        const core = ctx.cache(nativeFunctionCache, a.project, { address }, () => {
          const report = ctx.report(a.project);
          return nativeCore(report, indexOf(report).fnByAddr.get(address));
        });
        items.push(renderNative(ctx, a.project, core, share, legend));
      }
    } catch (error) {
      errors.push([t, error.message]);
    }
  }
  if (!items.length && errors.length) throw Error(errors.map((e) => e.join(": ")).join("; "));
  const build = (functions) => ({ format: "ghost-compact/1", tool: "analyze", rev: ctx.rev(a.project), functions,
    ...(errors.length ? { errors } : {}),
    keys: dir.kind === "lua" ? { calls: "[source line or bytecode pc,name or call kind,target,confidence]", consts: "[value,source line or file offset,kind]", source: "[line,text]" }
      : { calls: "[site,target,name]", callers: "[site,caller,name]", consts: "[value,firstSite]", unsup: "[legendCode,count,sites]",
        asm: "[address,instruction]", pseudo: "[address,text]" },
    categories: "engine=direct engine observation; heur=heuristic; notes=user annotations; ev=shared evidence (unverified analyst notes); unsup=unsupported/inconclusive; no formal proofs are run here",
    legend: legend.size ? legend.toJSON() : undefined });
  // A whole repeat collapses to one marker; otherwise each function the
  // caller already holds is replaced by its digest.
  const whole = build(items);
  if (known.size && known.has(digestOf({ ...JSON.parse(JSON.stringify(whole)), detail: ctx.detail })))
    return seal(ctx, whole, a.known);
  return seal(ctx, build(items.map((block) => (known.has(block.d) ? { id: block.id, unchanged: true, d: block.d } : block))), a.known);
}

// --- search -----------------------------------------------------------------
function searchIndex(ctx, id) {
  const notes = notesDigest(ctx.db, id);
  return ctx.cache("search-index-v2", id, { notes }, () => {
    const report = ctx.report(id);
    const out = [];
    if (report.lua) {
      for (const f of report.lua.functions) out.push(["function", f.name ?? f.id, "lua:" + f.id, f.line ? "L" + f.line : null]);
      for (const c of report.lua.constants ?? [])
        out.push([c.kind === "string" ? "string" : "constant", String(c.raw), "luaconst:" + c.function, "L" + c.line]);
      for (const x of report.lua.xrefs ?? []) {
        if (x.kind === "field" && x.pc != null) out.push(["symbol", x.name, "luasource:"+x.function, x.access+" at VM PC "+x.pc]);
      }
      for (const g of new Set((report.lua.xrefs ?? []).filter((x) => x.kind === "global").map((x) => x.name)))
        out.push(["symbol", g, null, "global"]);
      return out;
    }
    const ix = indexOf(report);
    const renamed = names(ctx.db, id);
    for (const f of report.functions) {
      const s = f.semantic ?? {};
      const tags = [s.status ?? "legacy"];
      if (!(ix.callsFrom.get(f.address) ?? []).length) tags.push("leaf");
      if ((s.loops ?? []).length) tags.push("loop");
      if (s.valueBits === 64 && !hasUnverifiedSwitch(f)) tags.push("returns64");
      const ins = ix.instructionsIn(f.address, f.end, 4096);
      if (ins.some((i) => i.resolution === "unresolved indirect operand")) tags.push("indirect");
      if (!(ix.callersOf.get(f.address) ?? []).length) tags.push("uncalled");
      out.push(["function", renamed.get(f.address) ?? f.name, "fn:" + f.address, tags.join(",")]);
      if (f.demangledName && f.demangledName !== f.name) out.push(["function", f.demangledName, "fn:" + f.address, "demangled"]);
      for (const c of immediates(ins)) out.push(["constant", c.value, "ins:" + c.at, f.address]);
    }
    for (const s of report.symbols ?? []) out.push(["symbol", s.name, s.address ? "fn:" + s.address : null, s.kind]);
    for (const s of report.strings ?? []) out.push(["string", s.text, null, s.address]);
    for (const n of ctx.db.prepare("SELECT address,kind,text FROM notes WHERE project=?").all(id))
      out.push(["annotation", n.text, "fn:" + n.address, n.kind]);
    const mnemonics = new Map();
    for (const i of report.instructions ?? []) {
      const m = mnemonics.get(i.mnemonic) ?? { n: 0, at: [] };
      m.n++;
      if (m.at.length < 4) m.at.push(i.address);
      mnemonics.set(i.mnemonic, m);
    }
    for (const [m, v] of mnemonics) out.push(["instruction", m, "ins:" + v.at[0], `${v.n}x ${v.at.join(" ")}`]);
    return out;
  });
}

function search(ctx, a) {
  const kinds = new Set(a.kinds?.length ? a.kinds : ["function", "symbol", "string", "constant", "instruction", "annotation", "evidence"]);
  const query = a.query.toLowerCase();
  const tags = a.semantic ?? [];
  let projects;
  if (a.project) projects = [a.project];
  else projects = ctx.db.prepare("SELECT id FROM projects WHERE approved=1 ORDER BY id LIMIT 33").all().map((r) => r.id);
  const capped = projects.length > 32;
  projects = projects.slice(0, 32);
  const weight = { function: 0, symbol: 1, annotation: 1, evidence: 1, string: 2, constant: 2, instruction: 3 };
  const results = [];
  for (const id of projects) {
    let idx;
    try { idx = searchIndex(ctx, id); } catch { continue; }
    for (const [kind, text, ref, extra] of idx) {
      if (!kinds.has(kind)) continue;
      if (tags.length && (kind !== "function" || !tags.every((t) => String(extra).split(",").includes(t)))) continue;
      const t = String(text).toLowerCase();
      const score = !query ? 3 : t === query || t === "_" + query ? 0 : t.startsWith(query) || t.startsWith("_" + query) ? 1 : t.includes(query) ? 2 : -1;
      if (score < 0) continue;
      results.push({ score: score * 10 + weight[kind], len: t.length, row: [id.slice(0, 12), kind, String(text).slice(0, 120), ref, extra] });
    }
    if (kinds.has("evidence") && query) {
      const page = listEvidence(ctx.db, id, { sharedOnly: true, query: a.query.slice(0, 128), offset: 0, limit: 32 });
      for (const r of page.items) {
        ctx.shareEvidence(id, r.id);
        results.push({ score: 21, len: r.note.length, row: [id.slice(0, 12), "evidence", r.note.slice(0, 120), "ev:" + r.id, r.anchor] });
      }
    }
  }
  results.sort((x, y) => x.score - y.score || x.len - y.len || (x.row[2] < y.row[2] ? -1 : x.row[2] > y.row[2] ? 1 : 0));
  const limit = Math.min(a.limit ?? { brief: 12, standard: 40, detailed: 128 }[ctx.detail], 256);
  const offset = a.offset ?? 0;
  const page = results.slice(offset, offset + limit);
  const body = { format: "ghost-compact/1", tool: "search", query: a.query, total: results.length,
    hits: page.map((r) => r.row), key: "[projectPrefix,kind,text,ref,detail]",
    projects: projects.map((id) => [id.slice(0, 12), id]).filter(([p]) => page.some((r) => r.row[0] === p)),
    next: offset + limit < results.length ? offset + limit : null,
    ...(capped ? { warning: "Only the first 32 approved projects were searched; pass project to narrow." } : {}),
    note: "Ranking: exact > prefix > substring, then kind. Function tags are deterministic engine characteristics." };
  return seal(ctx, body, a.known);
}

// --- trace ------------------------------------------------------------------
function trace(ctx, a) {
  const depth = a.depth ?? 4;
  const maxNodes = a.maxNodes ?? { brief: 24, standard: 64, detailed: 128 }[ctx.detail];
  const base = { format: "ghost-compact/1", tool: "trace", rev: ctx.rev(a.project), scope: a.scope, direction: a.direction };
  if(a.scope==="jni"){
    if(!a.other)throw Error("Select the other approved project for the JNI trace");
    const left=ctx.report(a.project),right=ctx.report(a.other),reverse=left.language?.info.kind!=="jvm";
    return seal(ctx,{...base,other:a.other,javaProject:reverse?a.other:a.project,nativeProject:reverse?a.project:a.other,otherRev:ctx.rev(a.other),...jniNavigation(reverse?right:left,reverse?left:right,a.target,reverse,maxNodes)},a.known);
  }
  const dir=directory(ctx,a.project);
  if (dir.kind === "lua") {
    const report = ctx.report(a.project);
    const L = report.lua;
    if (a.scope === "variable" && L.info.virtualRecovery?.status === "decoded" && !a.variable) {
      const result = luaFieldTrace(L, a.target, depth, maxNodes);
      return seal(ctx, {...base, field:a.target, ...result, limits:["Static registration and call edges only. An empty registration list means no path was established within the trace bounds. Host invocation and path feasibility are unverified."]}, a.known);
    }
    const fid = resolveFromDirectory(ctx, a.project, dir, a.target);
    if (a.scope === "calls") {
      const seen = new Map([[fid, 0]]), queue = [fid], edges = [];
      while (queue.length && seen.size < maxNodes) {
        const cur = queue.shift();
        if (seen.get(cur) >= depth) continue;
        const next = a.direction === "forward"
          ? (L.callGraph ?? []).filter((c) => c.from === cur).map((c) => [c.target ?? c.to, c])
          : (L.callGraph ?? []).filter((c) => (c.target ?? c.to) === cur).map((c) => [c.from, c]);
        for (const [n, c] of next) {
          edges.push([c.from, c.target ?? c.to ?? c.name ?? null, c.line ?? c.pc, c.confidence]);
          if (n && !seen.has(n)) { seen.set(n, seen.get(cur) + 1); queue.push(n); }
        }
      }
      return seal(ctx, { ...base, root: "lua:" + fid, edges: bounded(edges, maxNodes), key: "[from,to,source line or bytecode pc,confidence]",
        truncated: queue.length > 0, limits: ["Dynamic calls, metatables and runtime-loaded code are not traced."] }, a.known);
    }
    if (a.scope === "variable") {
      if (!a.variable) throw Error("variable scope needs variable");
      const refs = (L.xrefs ?? []).filter((x) => x.name === a.variable && (x.function === fid || a.direction === "any"))
        .map((x) => [x.line ?? x.pc, x.function, x.kind, x.access ?? null, x.target]);
      return seal(ctx, { ...base, root: "lua:" + fid, variable: a.variable, rows: bounded(refs, maxNodes),
        key: "[line,function,kind,access,binding]", limits: ["Lexical binding references only; aliasing through tables is unresolved."] }, a.known);
    }
    throw Error("Lua projects support calls and variable traces");
  }
  const root = resolveFromDirectory(ctx, a.project, dir, a.target);
  if (a.scope === "calls") {
    // Served from the cached adjacency; the report is not parsed when warm.
    const g = callGraph(ctx, a.project);
    const seen = new Map([[root, 0]]), queue = [root], edges = [];
    let truncated = false;
    while (queue.length) {
      const cur = queue.shift();
      if (seen.get(cur) >= depth) { if ((a.direction === "forward" ? g.out[cur] : g.inn[cur])?.length) truncated = true; continue; }
      const next = a.direction === "forward"
        ? (g.out[cur] ?? []).map(([to, site]) => [to, [cur, to, site]])
        : (g.inn[cur] ?? []).map(([caller, site]) => [caller, [caller, cur, site]]);
      for (const [n, e] of next) {
        edges.push(e);
        if (!seen.has(n)) {
          if (seen.size >= maxNodes) { truncated = true; continue; }
          seen.set(n, seen.get(cur) + 1);
          queue.push(n);
        }
      }
    }
    const nodes = [...seen].map(([addr, d]) => [addr, g.label[addr] ?? null, d]);
    return seal(ctx, { ...base, root: "fn:" + root, nodes: bounded(nodes, maxNodes), edges: bounded(edges, maxNodes * 2),
      key: { nodes: "[function,name,depth]", edges: "[caller,callee,site]" }, truncated,
      limits: ["Direct calls only; indirect and dynamically resolved calls are excluded.", "Object files carry pending call relocations that are not edges."] }, a.known);
  }
  const report = ctx.report(a.project);
  const ix = indexOf(report);
  const f = ix.fnByAddr.get(root);
  if(a.scope==="memory" && /^0x[0-9a-f]+$/i.test(a.anchor??"") && a.direction==="backward"){
    const addr=hex(a.anchor);
    const row=ix.insByAddr.get(addr);
    if(row && scalarFieldAccess(row,report.info.architecture)?.mode==="write")
      return seal(ctx,{...base,root:"fn:"+root,...fieldOrigin(report,ix,f,addr,depth,maxNodes)},a.known);
  }
  if (a.scope === "memory") {
    const m = memoryDependencies(report, f);
    return seal(ctx, { ...base, root: "fn:" + f.address, status: m.status,
      rows: bounded((m.items ?? []).map((x) => [x.address, x.kind, x.slot ?? x.target ?? x.operation ?? null, x.confidence]), maxNodes, "fn:" + f.address),
      key: "[address,kind,slotOrTarget,confidence]", storeEvidence: "mem:<stack-read address>", limits: m.limitations ?? [] }, a.known);
  }
  // Data dependencies.
  const graph = flowGraph(f);
  const anchorOf = () => {
    if (a.anchor && /^0x/.test(a.anchor)) return [{ kind: "instruction", address: hex(a.anchor) }];
    if (a.anchor) return [{ kind: "definition", id: a.anchor }];
    if (a.variable) return (f.semantic?.ssa ?? []).filter((x) => x.register === a.variable).map((x) => ({ kind: "definition", id: x.id }));
    return [];
  };
  const anchors = anchorOf();
  if (graph.status === "available" || graph.nodes.size) {
    if (!anchors.length) throw Error("Give anchor (instruction address or SSA id) or variable");
    const merged = new Map();
    let truncated = false;
    for (const anchor of anchors.slice(0, 8)) {
      const r = traceFlow(graph, anchor, a.direction === "forward" ? "forward" : "backward", a.mode ?? "data");
      truncated ||= r.truncated;
      for (const x of r.items) if (!merged.has(x.id) || merged.get(x.id).depth > x.depth) merged.set(x.id, x);
    }
    const rows = [...merged.values()].filter((x) => x.depth <= depth).sort((x, y) => x.depth - y.depth)
      .map((x) => [x.address, x.operation, x.depth, x.influence, x.id]);
    return seal(ctx, { ...base, root: "fn:" + f.address, model: "SSA dataflow (engine)", graph: graph.status,
      rows: bounded(rows, maxNodes, "ssa:" + f.address), key: "[address,operation,depth,influence,id]", truncated,
      limits: graph.limits ?? graph.assumptions ?? [] }, a.known);
  }
  // Partial functions have no SSA model. Fall back to decoded register
  // reads/writes in linear order, labeled heuristic.
  const variable = a.variable ?? (a.anchor && ix.insByAddr.get(hex(a.anchor))?.writes?.[0]);
  if (!variable) throw Error("This function has no SSA model; give a register name as variable");
  const ins = ix.instructionsIn(f.address, f.end, 4096);
  const tracked = new Set([variable]);
  const rows = [];
  const order = a.direction === "forward" ? ins : [...ins].reverse();
  const startAt = a.anchor ? BigInt(a.anchor) : null;
  for (const i of order) {
    const v = BigInt(i.address);
    if (startAt !== null && (a.direction === "forward" ? v < startAt : v > startAt)) continue;
    const reads = i.reads ?? [], writes = i.writes ?? [];
    if (a.direction === "forward") {
      if (reads.some((r) => tracked.has(r))) { rows.push([i.address, i.mnemonic + " " + i.operands, "reads", writes]); writes.forEach((w) => tracked.add(w)); }
      else writes.forEach((w) => tracked.delete(w));
    } else if (writes.some((w) => tracked.has(w))) {
      rows.push([i.address, i.mnemonic + " " + i.operands, "defines", reads]);
      writes.forEach((w) => tracked.delete(w));
      reads.forEach((r) => tracked.add(r));
    }
    if (rows.length >= maxNodes) break;
  }
  return seal(ctx, { ...base, root: "fn:" + f.address, variable, model: "heuristic: decoded register reads/writes in linear address order",
    rows: bounded(rows, maxNodes, "ins:" + f.address + "-" + f.end), key: "[address,instruction,role,registers]",
    limits: ["Heuristic: ignores control flow, memory and calls; this function lacks an SSA model.", ...(f.semantic?.limitations ?? [])] }, a.known);
}

// --- compare ----------------------------------------------------------------
function functionSummary(core) {
  return { status: core.status, bytes: core.bytes, instructions: core.instructions, sig: core.signature, cfg: core.cfg };
}
function setDiff(left, right) {
  const L = new Set(left), R = new Set(right);
  return { added: [...R].filter((x) => !L.has(x)), removed: [...L].filter((x) => !R.has(x)) };
}
async function compare(ctx, a) {
  const other = a.other ?? a.project;
  const left = ctx.report(a.project), right = ctx.report(other);
  requireSameEngine([{ id: a.project, report: left }, { id: other, report: right }]);
  const legend = new Legend();
  const base = { format: "ghost-compact/1", tool: "compare", rev: ctx.rev(a.project), ...(other !== a.project ? { otherRev: ctx.rev(other) } : {}) };
  if (!a.address) {
    if (other === a.project) throw Error("Binary comparison needs other");
    if (left.lua || right.lua) throw Error("Binary comparison supports native projects; compare Lua functions individually");
    const result = ctx.cache("compare-binaries-aligned-v2", a.project, { other }, () => {
      const lmap = new Map(left.functions.map((f) => [f.name, f])), rmap = new Map(right.functions.map((f) => [f.name, f]));
      const changed = [], ambiguous=new Set();let same=0;
      for(const report of [left,right]){
        const seen=new Set();
        for(const fn of report.functions){if(seen.has(fn.name))ambiguous.add(fn.name);seen.add(fn.name);}
      }
      for (const [name, g] of rmap) {
        const f = lmap.get(name);
        if (!f || ambiguous.has(name)) continue;
        if(f.sha256===g.sha256 && !indexOf(left).callsFrom.has(f.address) && !indexOf(right).callsFrom.has(g.address)){same++;continue;}
        const d = diffIntervals(left, f, right, g, 0, 0, "assembly");
        if(f.sha256===g.sha256 && !d.total){same++;continue;}
        changed.push([name, f.address, g.address, d.total, Number(BigInt(g.end) - BigInt(g.address)) - Number(BigInt(f.end) - BigInt(f.address))]);
      }
      return { changed, added: [...rmap.keys()].filter((n) => !lmap.has(n)), removed: [...lmap.keys()].filter((n) => !rmap.has(n)),
        same, ambiguous:[...ambiguous],
        before: { functions: left.functions.length, arch: left.info.architecture, format: left.info.format },
        after: { functions: right.functions.length, arch: right.info.architecture, format: right.info.format } };
    }, [other]);
    const lv = { brief: 16, standard: 64, detailed: 512 }[ctx.detail];
    return seal(ctx, { ...base, mode: "binaries", before: result.before, after: result.after, unchanged: result.same, ambiguousNames:bounded(result.ambiguous,lv),
      changed: bounded(result.changed, lv), changedKey: "[name,beforeAddress,afterAddress,alignedEdits,byteSizeDelta]",
      added: bounded(result.added, lv), removed: bounded(result.removed, lv),
      formal: "not run; use ghost_compare with address, otherAddress and formal=true for one function pair",
      limits: legend.codes(["Functions are matched by symbol name; renamed or stripped functions appear as added/removed.",
        "Instruction sequences align within and between matching CFG blocks."]), legend }, a.known);
  }
  if (left.lua || right.lua) throw Error("Function comparison supports native projects");
  const f = resolveNative(left, ctx, a.project, a.address);
  const g = resolveNative(right, ctx, other, a.otherAddress ?? a.address);
  const lc = ctx.cache(nativeFunctionCache, a.project, { address: f.address }, () => nativeCore(left, f));
  const rc = ctx.cache(nativeFunctionCache, other, { address: g.address }, () => nativeCore(right, g));
  const sameISA = left.info.architecture === right.info.architecture;
  const d = diffIntervals(left, f, right, g, 0, { brief: 8, standard: 32, detailed: 256 }[ctx.detail], "assembly");
  const consts = setDiff(lc.consts.map((c) => c.value), rc.consts.map((c) => c.value));
  const calls = setDiff(lc.calls.map((c) => c.name ?? c.to), rc.calls.map((c) => c.name ?? c.to));
  const material = [];
  if (sameISA && lc.sha256 === rc.sha256) material.push("byte-identical function intervals");
  else {
    if (lc.normalized && lc.normalized === rc.normalized) material.push("equal normalized scalar projection digest (modeled projection only)");
    if (d.total) material.push(`${d.total} aligned instruction edit(s)`);
    if (consts.added.length || consts.removed.length) material.push(`immediates changed: +${consts.added.join(",") || "none"} -${consts.removed.join(",") || "none"}`);

    if (lc.signature.valueBits !== rc.signature.valueBits) material.push(`return width differs: ${lc.signature.valueBits} vs ${rc.signature.valueBits}`);
    if (lc.status !== rc.status) material.push(`model status differs: ${lc.status} vs ${rc.status}`);
  }
  if (calls.added.length || calls.removed.length) material.push(`direct callees changed: +${calls.added.join(",") || "none"} -${calls.removed.join(",") || "none"}`);
  let formal = { status: "not-requested", note: "Ordinary comparison only. Set formal=true to run the full-width Z3 return comparison." };
  if (a.formal) {
    if (lc.status !== "modeled" || rc.status !== "modeled") {
      formal = { status: "unsupported", reason: "Formal comparison needs both functions fully modeled; partial reconstruction is never treated as equivalence." };
    } else {
      const proof = ctx.operations.get("proof_compare_functions");
      const value = await proof({ project: a.project, address: f.address, other, otherAddress: g.address,
        leftCarriers: lc.signature.inputs.map((x) => x.register ?? x.name ?? x),
        rightCarriers: rc.signature.inputs.map((x) => x.register ?? x.name ?? x), assume: [] }, left);
      formal = { status: value.status, scope: value.scope, ...(value.analysisProjectionBits ? { analysisProjectionBits: value.analysisProjectionBits } : {}),
        counterexample: value.counterexample ?? null, diagnostics: value.diagnostics ?? [],
        provenance: value.provenanceVerification ?? null, ref: `proof:${f.address}:${g.address}`,
        kind: "formal (Z3) over the full architectural return register; not cached" };
    }
  }
  return seal(ctx, { ...base, mode: "functions", left: { id: "fn:" + f.address, name: f.name, ...functionSummary(lc) },
    right: { id: "fn:" + g.address, name: g.name, ...(other !== a.project ? { project: other.slice(0, 12) } : {}), ...functionSummary(rc) },
    byteIdentical: sameISA && lc.sha256 === rc.sha256, material,
    rows: d.items.map((x) => [x.ordinal, x.before ? [x.before.address, x.before.mnemonic + " " + x.before.operands] : null,
      x.after ? [x.after.address, x.after.mnemonic + " " + x.after.operands] : null]),
    alignment: {criterion:d.criterion,ambiguous:d.ambiguous,edits:d.items.map(x=>({index:x.ordinal,change:x.change,ambiguous:x.ambiguous}))}, rowsKey: "[editIndex,[before address,instruction],[after address,instruction]]", differingOrdinals: d.total,
    formal, empirical: "none run", limits: legend.codes(d.limitations), legend }, a.known);
}

// --- evidence ---------------------------------------------------------------
async function evidence(ctx, a) {
  const report = ctx.report(a.project);
  if (a.rev && a.rev !== ctx.rev(a.project))
    throw Error(`Stale reference: analysis revision is now ${ctx.rev(a.project)}; re-run ghost_analyze for fresh references`);
  const ix = report.lua ? null : indexOf(report);
  const offset = a.offset ?? 0;
  const lim = Math.min(a.limit ?? { brief: 48, standard: 128, detailed: 256 }[ctx.detail], 256);
  const page = (rows) => ({ rows: rows.slice(offset, offset + lim), total: rows.length,
    next: offset + lim < rows.length ? offset + lim : null });
  const fnAt = (x) => {
    const f = ix.fnByAddr.get(hex(x)) ?? ix.containing(x);
    if (!f) throw Error("No function contains " + x);
    return f;
  };
  const out = [];
  for (const text of [...new Set(a.refs)].slice(0, 16)) {
    const r = parseRef(text);
    try {
      if (["fn", "ins", "bytes", "ir", "expr", "alias", "mem", "layout", "types", "signature", "ssa", "cfg", "blk", "pseudo", "diag", "xref", "proof"].includes(r.kind) && report.lua)
        throw Error("Native reference on a Lua project");
      if (["lua", "luacfg", "luaconst", "luaop", "luasource", "luarel", "luaeffect", "src"].includes(r.kind) && !report.lua)
        throw Error("Lua reference on a native project");
      switch (r.kind) {
        case "fn": {
          const f = fnAt(r.a);
          const core = ctx.cache(nativeFunctionCache, a.project, { address: f.address }, () => nativeCore(report, f));
          const { asm, pseudo, behavior, memory, ...summary } = core;
          out.push({ ref: text, kind: "function", ...summary, behavior: page(behavior).rows, memory: page(memory).rows });
          break;
        }
        case "ins": {
          const end = r.b ?? hex(BigInt(r.a) + 1n);
          if (BigInt(end) <= BigInt(r.a)) throw Error("End must follow start");
          const rows = ix.instructionsIn(r.a, end, 4096).map((i) => [i.address, i.bytes, i.mnemonic, i.operands, i.offset ?? null]);
          out.push({ ref: text, kind: "instructions", key: "[address,bytes,mnemonic,operands,fileOffset]", ...page(rows) });
          break;
        }
        case "bytes": {
          const ops = ctx.operations.get("read_bytes");
          const len = Number(BigInt(r.b) - BigInt(r.a));
          if (len < 1 || len > 4096) throw Error("Byte ranges are limited to 4096 bytes");
          const value = ops({ project: a.project, address: r.a, length: len }, report);
          out.push({ ref: text, kind: "original-bytes", source: "approved original file bytes", ...value });
          break;
        }
        case "ir": {
          const f = fnAt(r.a);
          const s = BigInt(r.a), e = r.b ? BigInt(r.b) : BigInt(f.end);
          const rows = (f.semantic?.ir ?? []).filter((i) => BigInt(i.address) >= s && BigInt(i.address) < e)
            .map((i) => [i.address, i.op, i.operands, i.writes, i.valueBits ?? null, i.reachable, i.op === "opaque" ? i.decoded : undefined].filter((x) => x !== undefined));
          out.push({ ref: text, kind: "ir", function: f.address, key: "[address,op,operands,writes,valueBits,reachable,decoded?]", ...page(rows) });
          break;
        }
        case "expr": {
          const f = fnAt(r.a);
          const definitions = new Map((f.semantic?.ssa ?? []).map((d) => [d.id, d]));
          const rows = (f.semantic?.lines ?? []).filter((line) => line.expressionDefinition)
            .map((line) => {
              const d = definitions.get(line.expressionDefinition);
              if (!d || d.address !== line.address || d.operationBits !== line.expressionBits)
                throw Error("Expression does not match its saved SSA definition");
              return [line.address, d.id, d.op, line.expressionBits, d.operands, line.text];
            });
          out.push({ ref: text, kind: "integer-expressions", function: f.address, offset,
            scope: "Typed scalar assignments with SSA operands. Other statements are outside this view.",
            key: "[instruction,definition,operator,width,operandDefinitionsOrImmediates,text]", ...page(rows) });
          break;
        }
        case "alias": {
          const f = fnAt(r.a);
          const { rows, ...summary } = stackAliases(f, hex(r.a));
          out.push({ ref: text, kind: "stack-aliases", function: f.address, offset, ...summary,
            scope: "Half-open byte intervals within one activation. Independent of execution order.",
            key: "[instruction,access,start,end,relation,overlapBytes]", ...page(rows) });
          break;
        }
        case "mem": {
          const f = fnAt(r.a);
          const read = memoryDependencies(report, f).items.find(
            (item) => item.address === hex(r.a) && item.kind === "stack-read");
          if (!read) throw Error("No modeled local stack read at this address");
          const rows = (read.reachingStores ?? []).flatMap((cell) =>
            (cell.addresses.length ? cell.addresses : [null]).map((store) =>
              [cell.slot, cell.status, store]));
          out.push({ ref: text, kind: "reaching-stores", function: f.address, offset,
            scope: "Confined stack storage on observed direct edges",
            status: rows.length ? "available" : "unresolved",
            key: "[cell,dependency,storeAddress]", ...page(rows) });
          break;
        }
        case "layout": {
          const f = ix.fnByAddr.get(hex(r.a));
          if (!f) throw Error("No function starts at " + r.a);
          const { rows, ...summary } = objectLayout(report.info, f, ix.instructionsIn(f.address, f.end, 4097));
          out.push({ ref: text, kind: "object-access-layout", function: f.address, offset, ...summary,
            scope: "Register-relative observed byte ranges within reachable basic blocks. Object identity, bounds and source fields are inferred only as candidates.",
            ...page(rows) });
          break;
        }
        case "signature": {
          const f = ix.fnByAddr.get(hex(r.a));
          if (!f) throw Error("No function starts at " + r.a);
          const { rows, ...summary } = signatureEvidence(report, f, ix);
          out.push({ ref: text, kind: "abi-carrier-evidence", function: f.address, offset, ...summary,
            scope: "Observed callee entry uses and same-block writes before direct calls. Source types and unused arguments remain unknown.",
            ...page(rows) });
          break;
        }
        case "types": {
          const f = ix.fnByAddr.get(hex(r.a));
          if (!f) throw Error("No function starts at " + r.a);
          const { rows, ...summary } = typeConstraints(f);
          out.push({ ref: text, kind: "type-constraints", function: f.address, offset, ...summary,
            scope: "Saved scalar SSA widths and operand interpretations. Source types remain unknown.",
            ...page(rows) });
          break;
        }
        case "ssa": {
          const f = fnAt(r.a);
          const validation = validateSSA(f);
          if (validation.status === "invalid") {
            out.push({ ref: text, kind: "ssa", function: f.address, validation, rows: [] });
            break;
          }
          const rows = (f.semantic?.ssa ?? []).map((x) => [x.id, x.address, x.op, x.register, x.width, x.operands, x.constant ?? null]);
          out.push({ ref: text, kind: "ssa", function: f.address, validation, status: f.semantic?.status ?? "legacy",
            key: "[id,address,op,register,width,operands,constant]", ...page(rows) });
          break;
        }
        case "cfg": {
          const f = fnAt(r.a);
          out.push({ ref: text, kind: "cfg", function: f.address, nodes: (f.cfg?.nodes ?? []).map((n) => [n.address, n.end]),
            edges: (f.cfg?.edges ?? []).map((e) => [e.from, e.to, e.kind]), reachable: f.cfg?.reachable?.length ?? 0 });
          break;
        }
        case "blk": {
          const f = fnAt(r.a);
          const node = (f.cfg?.nodes ?? []).find((n) => n.address === hex(r.a));
          if (!node) throw Error("No basic block starts at " + r.a);
          out.push({ ref: text, kind: "block", function: f.address, range: [node.address, node.end],
            successors: (f.cfg.edges ?? []).filter((e) => e.from === node.address).map((e) => [e.to, e.kind]),
            asm: ix.instructionsIn(node.address, node.end, 1024).map((i) => [i.address, i.mnemonic + " " + i.operands]) });
          break;
        }
        case "pseudo": {
          const f = fnAt(r.a);
          const modeled = f.semantic?.status === "modeled";
          const rows = (recoveredLines(f) ?? (modeled ? f.semantic.lines : f.pseudocode ?? [])).map((l) => [l.address, l.text]);
          out.push({ ref: text, kind: "pseudocode", style: recoveredLines(f) ? "recovered source" : modeled ? "modeled" : "block-local (partial)", ...page(rows) });
          break;
        }
        case "diag": {
          const f = fnAt(r.a);
          out.push({ ref: text, kind: "diagnostics", status: f.semantic?.status ?? "legacy",
            ...page((f.semantic?.diagnostics ?? []).map((d) => [d.address, d.reason])), limitations: f.semantic?.limitations ?? [] });
          break;
        }
        case "xref": {
          const v = hex(r.a);
          const f = ix.fnByAddr.get(v);
          const to = (ix.xrefsTo.get(v) ?? []).map((x) => [x.from, x.kind, ix.containing(x.from)?.address ?? null]);
          const from = f ? (ix.callsFrom.get(v) ?? []).map((x) => [x.from, x.kind, x.to]) : (ix.xrefsFrom.get(v) ?? []).map((x) => [x.from, x.kind, x.to]);
          out.push({ ref: text, kind: "xrefs", to: page(to).rows, from: page(from).rows, key: { to: "[site,kind,containingFunction]", from: "[site,kind,target]" } });
          break;
        }
        case "lua": {
          const core = ctx.cache("lua-fn-eclipse3", a.project, { fid: r.a }, () => luaCore(report, r.a));
          out.push({ ref: text, kind: "lua-function", ...core, source: page(core.source).rows });
          break;
        }
        case "luacfg": {
          const f = luaOf(report).functions.find((x) => x.id === r.a);
          if (!f) throw Error("Unknown Lua function");
          out.push({ ref: text, kind: "lua-cfg", nodes: (f.cfg?.nodes ?? []).map((n) => [n.id, n.kind, n.line ?? n.pc ?? null, n.reachable]),
            edges: (f.cfg?.edges ?? []).map((e) => [e.from, e.to, e.kind, e.feasible ?? null]) });
          break;
        }
        case "luaconst": {
          const f = luaOf(report).functions.find((x) => x.id === r.a);
          if (!f) throw Error("Unknown Lua function");
          const rows = (f.constants ?? luaOf(report).constants?.filter((c) => c.function === r.a) ?? [])
            .map((c) => [c.id ?? null, c.kind, c.raw ?? c.value ?? null, c.line ?? null]);
          out.push({ ref: text, kind: "lua-constants", key: "[id,kind,raw,line]", ...page(rows) });
          break;
        }
        case "luaeffect": {
          const f = luaOf(report).functions.find(f=>f.id===r.a);
          if (!f) throw Error("Unknown Lua function");
          out.push({ref:text,kind:"lua-effects",classification:f.effects?.classification ?? "unavailable",
            totalSites:f.effects?.totalEvents, ...page(f.effects?.events ?? [])});
          break;
        }
        case "luarel": {
          const lua = luaOf(report);
          if (!lua.functions.some(f => f.id === r.a)) throw Error("Unknown Lua function");
          const rows = Object.entries(lua.relations ?? {}).flatMap(([kind, list]) =>
            list.filter(row => row.function === r.a).map(row => ({kind,...row})));
          out.push({ref:text,kind:"lua-relationships",...page(rows)});
          break;
        }
        case "luasource": {
          const f = luaOf(report).functions.find((x) => x.id === r.a);
          if (!f) throw Error("Unknown Lua function");
          const source = f.reconstruction;
          out.push({ ref: text, kind: "reconstructed-lua", status: source?.status ?? "unavailable",
            reason: source?.reason, model: source?.model, names: source?.names, ...page(source?.lines ?? []) });
          break;
        }
        case "luaop": {
          const f = luaOf(report).functions.find((x) => x.id === r.a);
          if (!f) throw Error("Unknown Lua function");
          const rows = (f.instructions ?? []).map((i) => [i.pc ?? null, i.opcode ?? i.op ?? i.name ?? null, i.text ?? (i.constantMask != null ? {operands:i.operands,constantMask:i.constantMask,offset:i.offset,endOffset:i.endOffset,captures:i.captures,descriptor:i.descriptor} : i.operands) ?? null, i.line ?? null]);
          out.push({ ref: text, kind: "lua-bytecode", status: rows.length ? "decoded" : "source project (no bytecode)", key: "[pc,opcode,operands,line]", ...page(rows) });
          break;
        }
        case "src": {
          const lines = (luaOf(report).originalSource ?? "").split(/\r\n|\n\r|[\r\n]/);
          const s = Number(r.a), e = Number(r.b ?? r.a);
          if (e < s || e - s > 400) throw Error("Source spans are limited to 400 lines");
          out.push({ ref: text, kind: "source", rows: lines.slice(s - 1, e).map((t, i) => [s + i, t]) });
          break;
        }
        case "ev": {
          const rec = getEvidence(ctx.db, a.project, r.a, true);
          ctx.shareEvidence(a.project, r.a);
          out.push({ ref: text, kind: "shared-evidence", anchor: rec.anchor, observation: rec.observation, note: rec.note,
            author: rec.author, revision: rec.revision, capturedAt: rec.capturedAt, reportRevision: rec.reportRevision,
            stale: rec.reportRevision !== ctx.project(a.project).revision, classification: "unverified annotation; observation captured by GhostCore" });
          break;
        }
        case "inv": {
          out.push({ ref: text, kind: "investigation", ...resumeState(ctx, a.project, r.a) });
          break;
        }
        case "proof": {
          const other = a.other ?? a.project;
          const value = await compare(ctx, { project: a.project, other, address: r.a, otherAddress: r.b, formal: true, detail: "brief" });
          out.push({ ref: text, kind: "proof", formal: value.formal, left: value.left?.id, right: value.right?.id });
          break;
        }
      }
    } catch (error) {
      out.push({ ref: text, error: error.message });
    }
  }
  return seal(ctx, { format: "ghost-compact/1", tool: "evidence", rev: ctx.rev(a.project), items: out }, a.known);
}

// --- resume -----------------------------------------------------------------
function resumeState(ctx, project, investigation) {
  const all = (fn) => {
    const rows = [];
    for (let offset = 0; offset < 1024; offset += 128) {
      const page = fn(offset);
      rows.push(...page.items);
      if (page.next === null) break;
    }
    return rows;
  };
  const first = investigationReport(ctx.db, project, investigation, { sharedOnly: true, offset: 0, limit: 128 });
  ctx.shareInvestigation(project, investigation);
  const hypotheses = all((offset) => offset ? investigationReport(ctx.db, project, investigation, { sharedOnly: true, offset, limit: 128 }).hypotheses : first.hypotheses);
  const links = all((offset) => offset ? investigationReport(ctx.db, project, investigation, { sharedOnly: true, offset, limit: 128 }).links : first.links);
  for (const l of links) ctx.shareEvidence(project, l.evidence);
  const current = ctx.project(project);
  const evidence = new Map();
  for (const l of links) {
    if (evidence.has(l.evidence)) continue;
    const rec = getEvidence(ctx.db, project, l.evidence, true);
    evidence.set(l.evidence, { ref: "ev:" + l.evidence, at: rec.anchor, note: rec.note.slice(0, 200),
      stale: rec.reportRevision !== current.revision || rec.engineRevision !== current.engine });
  }
  const linkOf = (h) => links.filter((l) => l.hypothesis === h).map((l) => [l.relation, "ev:" + l.evidence]);
  const pick = (status) => hypotheses.filter((h) => h.status === status)
    .map((h) => ({ id: h.id, claim: h.claim, ...(h.note ? { note: h.note } : {}), rev: h.revision, links: linkOf(h.id) }));
  const state = { objective: first.investigation.objective, title: first.investigation.title,
    findings: pick("confirmed"), open: [...pick("pending"), ...pick("inconclusive")], rejected: pick("rejected").map((h) => ({ id: h.id, claim: h.claim })),
    evidence: [...evidence.values()], competing: first.competingEvidence,
    checkpoint: first.checkpoints.items[0] ?? null };
  const report = ctx.load(project);
  const assumptions = ["Findings are analyst conclusions recorded locally; GHOST has not verified them.",
    ...(report.lua ? ["Lua analysis is static; runtime behavior is not modeled."] :
      [`ABI assumption: ${report.info?.abiHint ?? "unspecified"}`, `Instruction budget ${report.info?.instructionBudget ?? 32768}${report.info?.instructionLimitReached ? " reached; later code absent" : ""}`])];
  const remaining = [
    ...state.open.map((h) => `resolve hypothesis ${h.id}: ${h.claim}`),
    ...state.competing.map((h) => `hypothesis ${h} has supporting and contradicting evidence`),
    ...state.evidence.filter((e) => e.stale).map((e) => `re-check ${e.ref}: captured on an older analysis revision`),
  ];
  const stateDigest = digestOf(state);
  return { ...state, assumptions, remaining, revision: ctx.rev(project), stateDigest };
}

function resume(ctx, a) {
  if (!a.investigation) {
    const page = listInvestigations(ctx.db, a.project, { sharedOnly: true, offset: 0, limit: 32 });
    for (const i of page.items) ctx.shareInvestigation(a.project, i.id);
    ctx.project(a.project);
    return seal(ctx, { format: "ghost-compact/1", tool: "resume", rev: ctx.rev(a.project),
      investigations: page.items.map((i) => [i.id, i.title, i.objective.slice(0, 160)]), total: page.total,
      hint: "Pass investigation to restore its state." }, a.known);
  }
  const state = resumeState(ctx, a.project, a.investigation);
  if (a.since && a.since === state.stateDigest)
    return seal(ctx, { format: "ghost-compact/1", tool: "resume", rev: state.revision, unchanged: true, stateDigest: state.stateDigest,
      remaining: state.remaining }, a.known);
  let changes = null;
  if (a.checkpoint) {
    const cp = getInvestigationCheckpoint(ctx.db, a.project, a.investigation, a.checkpoint);
    const before = new Map(cp.hypothesisState.map((h) => [h.id, h]));
    const now = [...state.findings.map((h) => ({ ...h, status: "confirmed" })), ...state.open.map((h) => ({ ...h, status: "open" })),
      ...state.rejected.map((h) => ({ ...h, status: "rejected" }))];
    changes = now.filter((h) => !before.has(h.id) || before.get(h.id).revision !== h.rev)
      .map((h) => [h.id, before.get(h.id)?.status ?? "new", h.status, h.claim]);
  }
  return seal(ctx, { format: "ghost-compact/1", tool: "resume", ...state, ...(changes ? { changedSinceCheckpoint: changes } : {}),
    categories: "findings/open/rejected are analyst conclusions (unverified); evidence entries are GhostCore observations with analyst notes" }, a.known);
}

// --- batch ------------------------------------------------------------------
async function batch(ctx, a) {
  // A batch-level project is authorized before any operation runs.
  if (a.project) ctx.project(a.project);
  const runners = { overview, analyze, search, trace, compare, evidence };
  const seen = new Map();
  const results = [];
  let formal = 0;
  const share = Math.max(1500, Math.floor(ctx.budget * 1.5 / Math.max(1, a.ops.length)));
  for (const [i, op] of a.ops.entries()) {
    let args;
    try {
      // Sub-operations pass the same validation as direct tool calls.
      args = zod.strictObject(opSchemas[op.tool]).parse({ ...(a.project ? { project: a.project } : {}), detail: ctx.detail, ...op.args });
    } catch (error) {
      results.push({ op: i, tool: op.tool, error: "Invalid arguments: " + error.message.slice(0, 300) });
      continue;
    }
    const key = canonical([op.tool, args]);
    if (seen.has(key)) {
      ctx.meta.deduplicated = (ctx.meta.deduplicated ?? 0) + 1;
      results.push({ op: i, duplicateOf: seen.get(key) });
      continue;
    }
    seen.set(key, i);
    if (Date.now() - ctx.started > batchDeadlineMs) {
      results.push({ op: i, pending: true, note: "Batch time budget reached; re-issue this operation." });
      continue;
    }
    if (op.tool === "compare" && args.formal && ++formal > 2) {
      results.push({ op: i, error: "At most two formal comparisons per batch" });
      continue;
    }
    const sub = new Context({ db: ctx.db, load: ctx.load, storeDir: ctx.storeDir, operations: ctx.operations }, args, ctx.meta);
    sub.memo = ctx.memo;
    sub.rows = ctx.rows;
    sub.budget = Math.min(share, detailBudgets[sub.detail]);
    try {
      const value = await runners[op.tool](sub, args);
      for (const k of ["projects", "evidence", "investigations"])
        for (const v of sub.access[k]) ctx.access[k].add(v);
      const { __access, format, ...rest } = value;
      results.push({ op: i, ...rest });
    } catch (error) {
      for (const v of sub.access.projects) ctx.access.projects.add(v);
      results.push({ op: i, tool: op.tool, error: error.message });
    }
  }
  const body = { format: "ghost-compact/1", tool: "batch", ops: results,
    stats: { ops: a.ops.length, unique: seen.size, cacheHits: ctx.meta.cacheHits ?? 0, deduplicated: ctx.meta.deduplicated ?? 0 } };
  ctx.budget = detailBudgets[ctx.detail] * 2;
  return seal(ctx, body, a.known);
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------
export function registerCompoundTools(tool, { z, project, db, load, operations, storeDir }) {
  // Parameter text is repeated in every tool declaration a client renders;
  // keep it short. The enum already names the detail levels.
  const detail = z.enum(["brief", "standard", "detailed"]).optional();
  const known = z.array(z.string().regex(/^[0-9a-f]{16}$/)).max(64).optional().describe("digests already held");
  const target = z.string().min(1).max(128);
  const run = (fn) => async (args) => {
    const meta = {};
    const ctx = new Context({ db, load, storeDir, operations }, args, meta);
    const value = await fn(ctx, args);
    value.__meta = meta;
    return value;
  };
  const specs = {
    overview: ["Concise approved-project summary: format, architecture, coverage, significant functions, imports, limitations. Omit project to list approved projects.",
      { project: project.optional(), detail, known }, overview],
    analyze: ["Consolidated analysis of up to 8 functions (native address/name or Lua fN/name): signature, CFG, calls, callers, constants, diagnostics, pseudocode, assembly excerpt, annotations, shared evidence and evidence references.",
      { project, targets: z.array(target).min(1).max(maxTargets), detail, known }, analyze],
    search: ["Ranked, bounded search of approved projects by function, symbol, string, constant, instruction mnemonic, annotation or shared evidence; optional engine tags (modeled, partial, leaf, loop, returns64, indirect, uncalled).",
      { query: z.string().max(128), project: project.optional(),
        kinds: z.array(z.enum(["function", "symbol", "string", "constant", "instruction", "annotation", "evidence"])).max(7).optional(),
        semantic: z.array(z.enum(["modeled", "partial", "legacy", "leaf", "loop", "returns64", "indirect", "uncalled"])).max(4).optional(),
        offset: z.int().min(0).max(100000).optional(), limit: z.int().min(1).max(256).optional(), detail, known }, search],
    trace: ["Bounded dependency trace: scope=data (SSA, or labeled heuristic register flow), calls (direct call graph), memory (stack slots or backward field-store anchor), jni (other approved project, method ID or native address) or variable (Lua bindings; for recovered VM field writers, pass the field name as target and omit variable).",
      { project, target, other: project.optional(), scope: z.enum(["data", "calls", "memory", "variable","jni"]).default("calls"),
        direction: z.enum(["forward", "backward"]).default("forward"), anchor: z.string().max(100).optional(),
        variable: z.string().max(64).optional(), mode: z.enum(["data", "all"]).optional(),
        depth: z.int().min(0).max(8).optional(), maxNodes: z.int().min(1).max(128).optional(), detail, known }, trace],
    compare: ["Compare two functions (address + otherAddress, same or other project) or two approved binaries (other only). Formal Z3 proof only when formal=true.",
      { project, other: project.optional(), address: target.optional(), otherAddress: target.optional(),
        formal: z.boolean().default(false), detail, known }, compare],
    evidence: ["Retrieve exact evidence for references from earlier results (fn:, ins:, bytes:, ir:, expr:, alias:, mem:, layout:, signature:, types:, ssa:, cfg:, blk:, pseudo:, diag:, xref:, lua:, luacfg:, luaconst:, luaop:, luasource:, src:L, ev:, inv:, proof:). Paged.",
      { project, refs: z.array(z.string().regex(refPattern)).min(1).max(16), rev: z.string().max(120).optional(),
        other: project.optional(), offset: z.int().min(0).max(100000).optional(), limit: z.int().min(1).max(256).optional(), detail, known }, evidence],
    resume: ["Restore a shared investigation: objective, findings, open questions, evidence references, assumptions, revision and remaining work. Pass since (stateDigest) or checkpoint to get only changes.",
      { project, investigation: z.string().uuid().optional(), since: z.string().regex(/^[0-9a-f]{16}$/).optional(),
        checkpoint: z.string().uuid().optional(), detail, known }, resume],
    batch: ["Run up to 16 independent overview/analyze/search/trace/compare/evidence operations locally in one request, with deduplication and shared intermediate results.",
      { project: project.optional(), ops: z.array(z.strictObject({ tool: z.enum(["overview", "analyze", "search", "trace", "compare", "evidence"]),
        args: z.record(z.string(), z.json()).default({}) })).min(1).max(maxBatchOps), detail }, batch],
  };
  const schemas = {};
  for (const [name, [description, shape, fn]] of Object.entries(specs)) {
    schemas[name] = shape;
    tool(name, description, shape, run(fn), false, { compact: true });
  }
  opSchemas = schemas;
  zod = z;
}
let opSchemas = null;
let zod = null;
export { estimateTokens };
