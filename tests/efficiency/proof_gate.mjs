// GHOST 9.2 formal proof regression gate for the compound and cached paths.
//
// Every 9.1 CA-01 case runs through four routes: the legacy
// ghost_proof_compare_functions tool, ghost_compare(formal), a ghost_batch
// operation and a proof: evidence reference. All must agree on the verdict
// and counterexample, and every counterexample is replayed natively. Then:
// warm repeats (no proof caching), partial functions, cancellation during a
// proof, concurrent proofs, and a sustained mixed workload with memory sampling.
//
// Usage: node tests/efficiency/proof_gate.mjs [sustainedRequests] [out.json]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const sustained = Number(process.argv[2] ?? 600);
const out = process.argv[3] ?? "dist/v92/proof-gate.json";
const fx = buildFixture({ prefix: "ghost-proofgate-" });
const temp = mkdtempSync(join(tmpdir(), "ghost-proofgate-asm-"));
const run = (exe, args) => execFileSync(exe, args, { env: fx.env, encoding: "utf8", timeout: 30000 }).trim();
const target = {};
for (const arch of ["arm64", "x86_64"]) {
  const object = join(temp, arch + ".o");
  run("/usr/bin/clang", ["-arch", arch, "-c", `fixtures/claude_audit/proof_projection_${arch}.S`, "-o", object]);
  target[arch] = { object, id: fx.admin("approve", object), functions: JSON.parse(run(join(root, "GhostCLI"), [object])).functions };
}
const at = (arch, name) => target[arch].functions.find((f) => f.name === "_" + name);
const abi = { arm64: ["0", "1", "2"], x86_64: ["di", "si", "dx"] };
function replay(arch, name, inputs, carriers) {
  const src = join(temp, `r-${arch}-${name}.c`), exe = join(temp, `r-${arch}-${name}`);
  const args = ["0ULL", "0ULL", "0ULL"];
  carriers.forEach((reg, i) => { args[abi[arch].indexOf(reg.slice(1))] = inputs["arg" + i] + "ULL"; });
  writeFileSync(src, `#include <stdint.h>\n#include <stdio.h>\nextern uint64_t ${name}(uint64_t,uint64_t,uint64_t);\n` +
    `int main(void){printf("0x%llx\\n",(unsigned long long)${name}(${args.join(",")}));}\n`);
  run("/usr/bin/clang", ["-arch", arch, src, target[arch].object, "-o", exe]);
  return BigInt(run(exe, []));
}

const client = new Client({ name: "ghost-proof-gate", version: "1" });
const transport = new StdioClientTransport({ command: join(root, "GhostMCP"), args: ["--profile", "full"],
  env: { ...fx.env, GHOST_REQUESTS_PER_MINUTE: "10000" }, stderr: "ignore" });
await client.connect(transport);
const pid = transport.pid;
const rss = () => Number(execFileSync("/bin/ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim()) * 1024;
const json = async (name, args, options) => {
  const r = await client.callTool({ name, arguments: args }, options);
  const text = r.content?.[0]?.text ?? "";
  if (r.isError) throw Error(name + ": " + text);
  return r.structuredContent?.data ?? JSON.parse(text);
};
const results = { routes: [], warm: null, partial: null, cancellation: null, concurrent: null, sustained: null };

const cases = [
  ["arm64", "ident", "arm64", "lowonly", "proven-different"],
  ["arm64", "movfull", "arm64", "movlow", "proven-different"],
  ["x86_64", "ident", "x86_64", "lowonly", "proven-different"],
  ["arm64", "ident", "x86_64", "ident", "proven-equivalent"],
  ["arm64", "lowonly", "x86_64", "lowonly", "proven-equivalent"],
  ["arm64", "sum32", "arm64", "sum32b", "proven-equivalent"],
  ["arm64", "sum32", "x86_64", "sum32", "proven-equivalent"],
];
let falseCertificates = 0;
for (const [la, ln, ra, rn, expected] of cases) {
  const l = at(la, ln), r = at(ra, rn);
  const pl = target[la].id, pr = target[ra].id;
  const legacy = await json("ghost_proof_compare_functions", { project: pl, address: l.address, other: pr, otherAddress: r.address,
    leftCarriers: l.semantic.inputs, rightCarriers: r.semantic.inputs });
  const compound = (await json("ghost_compare", { project: pl, address: l.address, other: pr, otherAddress: r.address, formal: true })).formal;
  const batched = (await json("ghost_batch", { project: pl, ops: [{ tool: "compare", args: { address: l.address, other: pr, otherAddress: r.address, formal: true } }] })).ops[0].formal;
  const ref = (await json("ghost_evidence", { project: pl, other: pr, refs: [`proof:${l.address}:${r.address}`] })).items[0].formal;
  const row = { left: la + ":" + ln, right: ra + ":" + rn, expected, legacy: legacy.status, compound: compound.status, batch: batched.status, ref: ref.status };
  for (const s of [legacy.status, compound.status, batched.status, ref.status]) {
    if (s === "proven-equivalent" && expected !== "proven-equivalent") falseCertificates++;
    assert.equal(s, expected, JSON.stringify(row));
  }
  for (const v of [compound, batched, ref]) {
    assert.deepEqual(v.counterexample, legacy.counterexample);
    assert.match(v.provenance, /Re-lifted approved source blobs/);
    assert.match(v.scope, /full 64-bit return register/);
  }
  if (expected === "proven-different") {
    const { inputs, left, right } = compound.counterexample;
    const nl = replay(la, ln, inputs, l.semantic.inputs), nr = replay(ra, rn, inputs, r.semantic.inputs);
    assert.equal(nl, BigInt(left));
    assert.equal(nr, BigInt(right));
    assert.notEqual(nl, nr);
    row.replay = { inputs, left: "0x" + nl.toString(16), right: "0x" + nr.toString(16) };
  }
  results.routes.push(row);
}
results.falseCertificates = falseCertificates;

// Warm repeat: proofs are never cached, so every repeat re-lifts and re-solves.
{
  const l = at("arm64", "ident"), r = at("arm64", "lowonly");
  const times = [];
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    const v = (await json("ghost_compare", { project: target.arm64.id, address: l.address, otherAddress: r.address, formal: true })).formal;
    times.push(Math.round(performance.now() - t));
    assert.equal(v.status, "proven-different");
    assert.match(v.provenance, /Re-lifted/);
  }
  const db = new DatabaseSync(join(fx.env.GHOST_STORE, "analysis-cache.sqlite3"));
  const proofRows = db.prepare("SELECT count(*) AS n FROM entries WHERE kind LIKE '%proof%' OR value LIKE '%proven-%'").get().n;
  db.close();
  assert.equal(proofRows, 0, "a formal verdict was stored in the analysis cache");
  results.warm = { repeats: 5, ms: times, proofRowsInCache: proofRows };
}

// Partial reconstructions are never presented as equivalence.
{
  const v = (await json("ghost_compare", { project: fx.ids.native, address: fx.fns.classify, other: fx.ids.nativeV2, otherAddress: fx.fns.classifyV2, formal: true })).formal;
  const same = (await json("ghost_compare", { project: fx.ids.native, address: fx.fns.classify, otherAddress: fx.fns.classify, formal: true })).formal;
  assert.equal(v.status, "unsupported");
  assert.equal(same.status, "unsupported", "a partial function compared with itself was certified");
  results.partial = { changedPair: v.status, identicalPartialPair: same.status };
}

// Cancellation during proof execution.
{
  const l = at("arm64", "sum32"), r = at("x86_64", "sum32");
  let cancelled = 0;
  for (let i = 0; i < 6; i++) {
    const ac = new AbortController();
    const p = json("ghost_compare", { project: target.arm64.id, address: l.address, other: target.x86_64.id, otherAddress: r.address, formal: true }, { signal: ac.signal });
    setTimeout(() => ac.abort(), 2 + i * 6);
    try { await p; } catch { cancelled++; }
  }
  assert(cancelled > 0, "no proof request was cancelled; the probe did not exercise cancellation");
  const after = (await json("ghost_compare", { project: target.arm64.id, address: l.address, other: target.x86_64.id, otherAddress: r.address, formal: true })).formal;
  assert.equal(after.status, "proven-equivalent");
  results.cancellation = { attempts: 6, cancelled, statusAfter: after.status };
}

// Concurrent proofs with interleaved ordinary analysis.
{
  const jobs = [];
  for (let i = 0; i < 32; i++) {
    const [la, ln, ra, rn, expected] = cases[i % cases.length];
    const l = at(la, ln), r = at(ra, rn);
    jobs.push(json("ghost_compare", { project: target[la].id, address: l.address, other: target[ra].id, otherAddress: r.address, formal: true })
      .then((v) => ({ ok: v.formal.status === expected, status: v.formal.status, expected })));
    jobs.push(json("ghost_analyze", { project: fx.ids.large, targets: ["stage_" + i] }).then(() => ({ ok: true })));
  }
  const settled = await Promise.allSettled(jobs);
  const wrong = settled.filter((s) => s.status === "fulfilled" && !s.value.ok);
  const failed = settled.filter((s) => s.status === "rejected").map((s) => s.reason.message);
  assert.equal(wrong.length, 0, JSON.stringify(wrong));
  for (const f of wrong) if (f.value.status === "proven-equivalent") falseCertificates++;
  results.concurrent = { proofs: 32, analyses: 32, wrongVerdicts: wrong.length, failed: failed.length, failures: [...new Set(failed)].slice(0, 4) };
}

// Sustained mixed workload: proofs, analyses, searches and traces.
{
  const before = rss();
  const samples = [before];
  let ok = 0, failed = 0, wrong = 0;
  const t0 = performance.now();
  const batchSize = 8;
  for (let i = 0; i < sustained; i += batchSize) {
    const wave = [];
    for (let k = i; k < Math.min(sustained, i + batchSize); k++) {
      const [la, ln, ra, rn, expected] = cases[k % cases.length];
      const l = at(la, ln), r = at(ra, rn);
      const kind = k % 4;
      wave.push((kind === 0 || kind === 2
        ? json("ghost_compare", { project: target[la].id, address: l.address, other: target[ra].id, otherAddress: r.address, formal: true })
            .then((v) => { if (v.formal.status !== expected) wrong++; })
        : kind === 1 ? json("ghost_analyze", { project: fx.ids.large, targets: ["stage_" + (k % 160)] })
        : json("ghost_search", { query: "stage_" + (k % 50) })).then(() => ok++, () => failed++));
    }
    await Promise.all(wave);
    if ((i / batchSize) % 10 === 0) samples.push(rss());
  }
  const seconds = (performance.now() - t0) / 1000;
  samples.push(rss());
  await new Promise((r) => setTimeout(r, 1500));
  const settledRss = rss();
  assert.equal(wrong, 0);
  assert.equal(failed, 0);
  results.sustained = { requests: sustained, ok, failed, wrongVerdicts: wrong, seconds: Math.round(seconds * 10) / 10,
    throughputPerSecond: Math.round((sustained / seconds) * 10) / 10, rssStartMiB: Math.round(before / 1048576),
    rssPeakMiB: Math.round(Math.max(...samples) / 1048576), rssEndMiB: Math.round(settledRss / 1048576),
    samplesMiB: samples.map((s) => Math.round(s / 1048576)) };
}
await client.close();
results.falseCertificates = falseCertificates;
assert.equal(falseCertificates, 0);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(results, null, 1));
console.log(JSON.stringify(results, null, 1));
console.log("PASS proof gate: four routes agree, counterexamples replayed natively, no proof caching, no false certificates");
