// Nothing that reads a report may use best-effort output.
//
// 1. Every library reader runs on a report whose bestEffort field throws when
//    read, and must answer exactly as it does without the field.
// 2. Best-effort lines moved into the modeled fields must still be refused by
//    proof, execution, signature and SSA code, and by the saved-capture check.
// 3. Every MCP tool, resource, index and local command runs on a stored report
//    whose best-effort bodies hold a canary, which must never come out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyzeBehavior, memoryDependencies } from "../Sources/GhostIntelligence/behavior.mjs";
import { flowGraph } from "../Sources/GhostIntelligence/flow.mjs";
import { signatureEvidence } from "../Sources/GhostIntelligence/signatures.mjs";
import { stackAliases } from "../Sources/GhostIntelligence/stack-ranges.mjs";
import { typeConstraints } from "../Sources/GhostIntelligence/types.mjs";
import { validateSSA } from "../Sources/GhostIntelligence/validate-ssa.mjs";
import { compileScalar } from "../Sources/GhostExec/scalar.mjs";
import { compareNativeProjections, scalarExpression } from "../Sources/GhostProof/native.mjs";
import { runAnalysisProgram } from "../sdk/program.mjs";
import { declarationView } from "../server/declaration-view.mjs";
import { diffIntervals } from "../server/diff.mjs";
import { indexOf } from "../server/efficiency/common.mjs";
import { recoverLocals } from "../server/local-values.mjs";
import { partialResult, recoveredLines } from "../server/partial-result.mjs";
import { captureVerifier } from "../server/proof-capture.mjs";

const cli = process.env.GHOST_TEST_CLI || resolve("dist/GhostCLI");
const folder = mkdtempSync(join(tmpdir(), "ghost-best-effort-readers-"));
const canary = "CANARY_BEST_EFFORT";
const source = `
extern int outside(int);
long plus(long x) { return x + 1; }
long twice(long x) { return x + x; }
long divide(long a, long b) { return a / b; }
unsigned long high(unsigned long a, unsigned long b) { return (unsigned __int128)a * b >> 64; }
int calls(int x) { return outside(x) + 3; }
int uses(int x) { return (int)plus(x) + calls(x + 2); }
int sum(const int *p, int n) { int s = 0; for (int i = 0; i < n; i++) s += p[i] / (i + 1); return s; }
void put(int *p, int v) { p[2] = v; }
`;
const carriers = { arm64: "x0", x86_64: "rdi" };
// JSON keeps only what a reader could store or send.
const answer = (work) => {
  try { return { result: JSON.parse(JSON.stringify(work() ?? null)) }; } catch (error) { return { error: error.message }; }
};
const find = (report, address) => {
  const f = report.functions.find((g) => g.address === address);
  if (!f) throw Error("Unknown function start");
  return f;
};

const readers = {
  scalarExpression: (r, f) => scalarExpression({ ...f, architecture: r.info.architecture }, [...(f.semantic.inputs ?? [])]),
  compileScalar: (r, f) => { const p = compileScalar(r, f.address); return { ...p, operations: [...p.operations], writes: [...p.writesByAddress] }; },
  signatureEvidence: (r, f) => signatureEvidence(r, f, indexOf(r)),
  validateSSA: (r, f) => validateSSA(f),
  typeConstraints: (r, f) => typeConstraints(f),
  stackAliases: (r, f) => stackAliases(f, f.address),
  flowGraph: (r, f) => { const g = flowGraph(f); return { status: g.status, limits: g.limits, text: JSON.stringify(g, (k, v) => v instanceof Map || v instanceof Set ? [...v] : v) }; },
  analyzeBehavior: (r, f) => ["overview", "inputs", "outputs", "effects"].map((view) => analyzeBehavior(r, f, view)),
  memoryDependencies: (r, f) => memoryDependencies(r, f),
  partialResult: (r, f) => partialResult(r, f),
  recoveredLines: (r, f) => recoveredLines(f),
  recoverLocals: (r, f) => recoverLocals(f, new Map(), () => {}),
  diffAssembly: (r, f) => diffIntervals(r, f, r, r.functions[0], 0, 64, "assembly"),
  diffPseudocode: (r, f) => diffIntervals(r, f, r, r.functions[0], 0, 64, "pseudocode"),
};
const gated = ["scalarExpression", "compileScalar"];
let db, checks = 0, forged = 0, calls = 0;
const project = {}, records = {}, clients = [];

async function connect(env) {
  const c = new Client({ name: "ghost-best-effort-readers", version: "1" });
  await c.connect(new StdioClientTransport({ command: resolve("dist/GhostMCP"), env: { ...env, GHOST_REQUESTS_PER_MINUTE: "10000",
    // Tools that are off by default count too.
    GHOST_FUNCTION_CONTEXT: "1", GHOST_WRITES: "1", GHOST_MCP_PROFILE: "full" }, stderr: "ignore" }));
  clients.push(c);
  return c;
}

try {
  writeFileSync(join(folder, "a.c"), source);
  const env = { ...process.env, GHOST_STORE: join(folder, "store") };
  delete env.GHOST_OFFLINE;
  const manage = (...args) => execFileSync(resolve("dist/ghost-project"), args, { env, encoding: "utf8", maxBuffer: 64 << 20 }).trim();
  for (const [arch, carrier] of Object.entries(carriers)) {
    const binary = join(folder, arch + ".o");
    execFileSync("/usr/bin/clang", ["-arch", arch, "-O1", "-c", join(folder, "a.c"), "-o", binary]);
    const read = (...extra) => JSON.parse(execFileSync(cli, [binary, "auto", "0", "32768", ...extra], { maxBuffer: 64 << 20 }));
    const plain = read(), full = read("--best-effort");
    const bodies = full.functions.filter((f) => f.semantic.bestEffort?.status === "available");
    assert(bodies.length >= 4 && full.functions.some((f) => f.semantic.status === "modeled"), arch);
    for (const f of bodies) assert.equal(f.semantic.status, "partial");

    // 1. The field throws when anything reads it.
    const trapped = structuredClone(plain);
    for (const f of trapped.functions)
      if (find(full, f.address).semantic.bestEffort)
        Object.defineProperty(f.semantic, "bestEffort", { get() { throw Error("bestEffort was read"); }, configurable: true });
    for (const f of plain.functions)
      for (const [name, reader] of Object.entries(readers)) {
        const a = answer(() => reader(plain, f)), b = answer(() => reader(trapped, find(trapped, f.address)));
        assert.deepEqual(b, a, `${arch} ${f.name} ${name}`);
        if (gated.includes(name) && f.semantic.status !== "modeled") assert.match(a.error ?? "accepted", /fully modeled/, `${arch} ${f.name} ${name}`);
        checks++;
      }
    for (const f of plain.functions.filter((g) => g.semantic.status !== "modeled")) {
      assert.equal(validateSSA(f).status, "unavailable");
      assert(!signatureEvidence(plain, f, indexOf(plain)).rows.some((row) => row.kind === "callee-entry-use"), f.name);
    }
    // These two walk whole reports, and one serializes what it is given.
    const canaried = structuredClone(full);
    for (const f of canaried.functions)
      if (f.semantic.bestEffort) {
        const b = f.semantic.bestEffort;
        b.convention = canary;
        b.limitations = [canary];
        for (const line of b.lines ?? []) line.text = canary + " " + line.text;
      }
    const viewed = declarationView(structuredClone(canaried), []), clean = declarationView(structuredClone(plain), []);
    for (const f of viewed.functions) delete f.semantic.bestEffort;
    assert.deepEqual(JSON.parse(JSON.stringify(viewed)), JSON.parse(JSON.stringify(clean)));

    // 2. Best-effort lines in the modeled fields.
    const plus = find(full, full.functions.find((f) => f.name === "_plus").address);
    assert.equal(plus.semantic.status, "modeled");
    for (const f of bodies) {
      for (const status of ["partial", "best-effort", "available", "modeled"]) {
        const report = structuredClone(full), g = find(report, f.address);
        g.semantic.status = status;
        g.semantic.lines = g.semantic.bestEffort.lines;
        g.semantic.style = g.semantic.bestEffort.style;
        const lifted = { ...g, architecture: arch };
        const why = `${arch} ${f.name} as ${status}`;
        assert.throws(() => scalarExpression(lifted, [carrier]), status === "modeled" ? Error : /fully modeled/, why);
        assert.equal((await compareNativeProjections(lifted, { ...plus, architecture: arch }, [carrier], [carrier], [])).status, "unsupported", why);
        assert.throws(() => compileScalar(report, f.address), status === "modeled" ? Error : /fully modeled/, why);
        assert(!signatureEvidence(report, g, indexOf(report)).rows.some((row) => row.kind === "callee-entry-use"), why);
        assert.notEqual(validateSSA(g).status, "valid", why);
        forged++;
      }
    }

    const id = project[arch] = manage("approve", binary);
    db = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"));
    const stored = JSON.parse(db.prepare("SELECT report FROM projects WHERE id=?").get(id).report);
    assert.deepEqual(stored.functions.map((f) => [f.address, f.semantic.status]), full.functions.map((f) => [f.address, f.semantic.status]));
    const verify = captureVerifier(db, find);
    for (const f of bodies) {
      const report = { ...stored, functions: structuredClone(full.functions) }, g = find(report, f.address);
      g.semantic.lines = g.semantic.bestEffort.lines;
      assert.throws(() => verify(id, report, f.address), /fully modeled/);
      g.semantic.status = "modeled";
      assert.throws(() => verify(id, report, f.address), /independent lift/);
    }

    // 3. A stored report that holds best-effort bodies, as a full export would.
    db.prepare("UPDATE projects SET report=? WHERE id=?").run(JSON.stringify({ ...stored, functions: canaried.functions }), id);
    db.close();
    db = undefined;
    manage("atlas-index", id);
    manage("knowledge-index", id);
    const investigation = JSON.parse(manage("investigation-create", id, "title", "objective", "tester")).id;
    manage("investigation-share", id, investigation, "on");
    records[arch] = { investigation };
    for (const f of bodies) {
      const shown = manage("evidence-capture", id, f.address, "note", "tester");
      assert(!shown.includes(canary), "evidence captured best-effort output");
      records[arch].evidence = JSON.parse(shown).id;
      manage("evidence-share", id, records[arch].evidence, "on");
    }
    for (const f of canaried.functions)
      for (const group of ["functions", "instructions", "symbols", "xrefs", "ssa", "cfg"]) {
        const scope = ["functions", "symbols"].includes(group) ? {} : { function: f.address };
        const out = runAnalysisProgram(canaried, { apiVersion: 2, kind: "analysis", id: "readers", source: { group, ...scope },
          steps: [{ op: "sort", field: group === "xrefs" || group === "cfg" ? "from" : "address", direction: "ascending" }] });
        assert(!JSON.stringify(out).includes(canary), group);
        checks++;
      }
  }

  const answered = new Set(), advertised = new Set();
  await Promise.all(Object.keys(carriers).map(async (arch) => {
    const client = await connect(env), id = project[arch];
    const { tools } = await client.listTools();
    const send = async (name, args) => {
      let reply;
      try { reply = await client.callTool({ name, arguments: args }); } catch (error) { reply = { isError: true, message: error.message }; }
      calls++;
      const text = JSON.stringify(reply);
      assert(!text.includes(canary), `${name} ${JSON.stringify(args)} sent best-effort output`);
      // A refused call would look clean.
      assert(!/request budget|busy/i.test(reply.isError ? text : ""), text);
      if (!reply.isError) answered.add(name);
    };
    const reader = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"), { readOnly: true });
    const report = JSON.parse(reader.prepare("SELECT report FROM projects WHERE id=?").get(id).report);
    assert(JSON.stringify(report).includes(canary));
    const nodes = reader.prepare("SELECT id FROM knowledge_node WHERE project=? AND kind IN ('function','binary')").all(id).map((n) => n.id);
    reader.close();
    assert(nodes.length > 1);
    for (const f of report.functions) {
      const refs = ["fn", "ssa", "cfg", "blk", "pseudo", "diag", "types", "signature", "alias", "mem", "layout", "xref", "expr"].map((k) => `${k}:${f.address}`)
        .concat(`ir:${f.address}-${f.end}`, `ins:${f.address}-${f.end}`, `proof:${f.address}:${f.address}`);
      const known = {
        project: id, other: id, end: f.end, targets: [f.address], refs, evidenceId: records[arch].evidence, investigationId: records[arch].investigation,
        prefix: "_", query: "add", anchor: { kind: "instruction", address: f.address },
        operations: ["analyze", "evidence"].map((tool) => ({ tool, args: tool === "analyze" ? { targets: [f.address] } : { refs } })),
      };
      for (const tool of tools) {
        const props = tool.inputSchema?.properties ?? {}, required = tool.inputSchema?.required ?? [], base = {};
        for (const [name, schema] of Object.entries(props))
          if (Object.hasOwn(known, name)) base[name] = known[name];
          else if (/address|start$/i.test(name) && schema.type === "string") base[name] = f.address;
          else if (!required.includes(name)) continue;
          else if (schema.enum) base[name] = schema.enum[0];
          else if (schema.type === "array") base[name] = [];
          else if (schema.type === "integer") base[name] = schema.minimum ?? 0;
          else base[name] = "a";
        if (tool.name === "ghost_batch") base.ops = known.operations;
        if (tool.name === "ghost_assign_type") Object.assign(base, { variable: "x0", type: "uint64_t" });
        if (tool.name === "ghost_trace") { base.target = f.address; base.anchor = f.address; }
        advertised.add(tool.name);
        const scopes = "node" in props ? nodes.map((node) => ({ ...base, node })) : [base];
        for (const scope of scopes) {
          await send(tool.name, scope);
          // Each value of each choice, such as a view or a level of detail.
          for (const [key, schema] of Object.entries(props))
            for (const choice of schema.enum ?? []) if (choice !== scope[key]) await send(tool.name, { ...scope, [key]: choice });
        }
      }
    }
    for (const key of ["metadata", "functions", "report"]) {
      assert(!JSON.stringify(await client.readResource({ uri: `ghost://project/${id}/${key}` })).includes(canary), key);
      calls++;
    }
  }));
  // Lua and other-language tools refuse native projects. The three solver
  // tools take an expression the caller wrote, not a report.
  assert(answered.has("ghost_get_function_context") && advertised.has("ghost_add_comment"));
  const elsewhere = /^ghost_(lua_|language_|proof_compare_(expressions|memory_effects)$|sym_explore_decision_tree$)/;
  assert.deepEqual([...advertised].filter((n) => !answered.has(n) && !elsewhere.test(n)), [], "tools that never answered");

  // Nothing derived from the report kept any of it either.
  db = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"), { readOnly: true });
  let tables = 0;
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    for (const row of db.prepare(`SELECT * FROM "${name}"`).all()) {
      if (name === "projects") delete row.report;
      const text = Object.values(row).map((v) => v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : String(v)).join("\n");
      assert(!text.includes(canary), `table ${name} kept best-effort output`);
    }
    tables++;
  }
  console.log(`PASS best-effort output reaches no reader: ${checks} library answers unchanged with the field trapped, ` +
    `${forged} forged functions refused, ${calls} MCP calls (${answered.size} tools answered) and ${tables} tables clean`);
} finally {
  await Promise.allSettled(clients.map((c) => c.close()));
  db?.close();
  rmSync(folder, { recursive: true, force: true });
}
