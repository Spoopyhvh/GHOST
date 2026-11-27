// GHOST 9.1 independent proof soundness campaign.
//
// Generates seeded pairs of straight-line C functions: algebraic rewrites
// (usually equivalent) and single-point mutations (usually different).
// Both functions are compiled for arm64 and x86_64 at several optimization
// levels and lifted by GhostCLI. Each pair GHOST can translate is compared
// with the production translator. Then:
//   proven-equivalent  -> both native functions run on boundary and random
//                         inputs. Any disagreement of the full 64-bit return
//                         register is a FALSE CERTIFICATE.
//   proven-different   -> the counterexample is replayed natively. It must
//                         reproduce both solver values and separate them.
// Usage: node tests/claude_audit/proof_differential.mjs [seed] [pairs] [out.json|-] [build]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareNativeProjections } from "../../Sources/GhostProof/native.mjs";

const cli = resolve(process.env.GHOST_TEST_CLI ?? "dist/GhostCLI");
const seed = Number(process.argv[2] ?? 0x91f00d);
const pairs = Number(process.argv[3] ?? 120);
const out = process.argv[4];
// One build per process keeps each process below the Z3 heap bound (CA-02).
const only = process.argv[5];
let state = seed >>> 0;
const rand = () => ((state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 2 ** 32);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const types = ["uint32_t", "uint64_t"];

function leaf(t) {
  if (rand() < 0.7) return `((${t})${pick(["a", "b"])})`;
  return `((${t})${pick([0, 1, 2, 3, 7, 255, 65535, 0x7fffffff, 0xffffffff])}u)`;
}
function expr(t, depth) {
  if (depth <= 0 || rand() < 0.2) return leaf(t);
  const k = rand();
  if (k < 0.15) return `((${t})(${pick(["uint8_t", "uint16_t", "uint32_t"])})${expr(t, depth - 1)})`;
  return `(${expr(t, depth - 1)} ${pick(["+", "-", "*", "&", "|", "^"])} ${expr(t, depth - 1)})`;
}
// Rewrites that preserve value on the return type.
const rewrites = [
  (e, t) => `((${e}) + (${t})0u)`,
  (e, t) => `((${e}) ^ (${t})b ^ (${t})b)`,
  (e, t) => `(((${e}) | (${t})a) - ((${t})a & ~(${e})))`, // == e
  (e, t) => `((${e}) * (${t})1u)`,
  (e, t) => `(((${e}) & (${t})a) | ((${e}) & ~(${t})a))`,
  (e, t) => `((${t})0u - ((${t})0u - (${e})))`,
];
// Mutations that usually change the value.
const mutations = [
  (e, t) => `((${e}) + (${t})1u)`,
  (e, t) => `((${e}) ^ (${t})0x80000000u)`,
  (e, t) => t === "uint64_t" ? `((${e}) ^ ((${t})1u << 32))` : `((${e}) ^ (${t})2u)`,
  (e, t) => `((${t})(uint32_t)(${e}))`,
  (e, t) => `((${e}) | (${t})a)`,
];

const fns = [];
for (let i = 0; i < pairs; i++) {
  const t = pick(types);
  const e = expr(t, 1 + Math.floor(rand() * 3));
  const equivalent = rand() < 0.5;
  const f = (pick(equivalent ? rewrites : mutations))(e, t);
  fns.push({ i, t, equivalent, left: `${t} pl${i}(${t} a, ${t} b) { return ${e}; }`,
    right: `${t} pr${i}(${t} a, ${t} b) { return ${f}; }` });
}

const temp = mkdtempSync(join(tmpdir(), "ghost-proof-diff-"));
const sh = (exe, args) => execFileSync(exe, args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 120000 });
const summary = { seed: "0x" + seed.toString(16), pairs, builds: {}, totals: {}, falseCertificates: [], badCounterexamples: [] };
const bump = (k) => (summary.totals[k] = (summary.totals[k] ?? 0) + 1);
const abiIndex = (arch, reg) => arch === "arm64" ? Number(reg.slice(1)) : ["di", "si", "dx"].indexOf(reg.slice(1));
const samples = [0n, 1n, 2n, 0x7fn, 0x80n, 0xffn, 0xffffn, 0x7fffffffn, 0x80000000n, 0xffffffffn, 0x100000000n,
  0x7fffffffffffffffn, 0x8000000000000000n, 0xffffffffffffffffn, 0x123456789abcdef0n];
for (let k = 0; k < 40; k++) samples.push(BigInt(Math.floor(rand() * 2 ** 32)) << 32n | BigInt(Math.floor(rand() * 2 ** 32)));

try {
  const src = join(temp, "pairs.c");
  writeFileSync(src, "#include <stdint.h>\n" + fns.map((f) => f.left + "\n" + f.right).join("\n") + "\n");
  for (const arch of ["arm64", "x86_64"]) for (const opt of ["-O0", "-O1", "-O2"]) {
    const key = arch + opt, obj = join(temp, key + ".o");
    if (only && only !== key) continue;
    sh("/usr/bin/clang", ["-arch", arch, opt, "-fno-stack-protector", "-c", src, "-o", obj]);
    const report = JSON.parse(sh(cli, [obj]));
    const byName = new Map(report.functions.map((f) => [f.name, { ...f, architecture: report.info.architecture }]));
    const counts = {};
    const toRun = [];
    for (const f of fns) {
      const L = byName.get("_pl" + f.i), R = byName.get("_pr" + f.i);
      const li = L.semantic.inputs ?? [], ri = R.semantic.inputs ?? [];
      // Only compare when carriers occupy the same ABI positions.
      const aligned = li.length === ri.length && li.every((r, j) => abiIndex(arch, r) === abiIndex(arch, ri[j]));
      let status = "not-comparable";
      let result = null;
      if (aligned) {
        result = await compareNativeProjections(L, R, li, ri);
        status = result.status;
      }
      counts[status] = (counts[status] ?? 0) + 1; bump(status);
      if (status === "proven-equivalent" || status === "proven-different")
        toRun.push({ f, result, li, status });
    }
    // One native program checks all certificates and counterexamples.
    const lines = ["#include <stdint.h>", "#include <stdio.h>"];
    for (const { f } of toRun) lines.push(`extern uint64_t pl${f.i}(uint64_t,uint64_t), pr${f.i}(uint64_t,uint64_t);`);
    lines.push("int main(void){", "static const uint64_t S[]={" + samples.map((v) => v + "ull").join(",") + "};",
      "unsigned n=sizeof S/sizeof S[0];");
    for (const { f, result, li, status } of toRun) {
      if (status === "proven-equivalent") {
        lines.push(`for(unsigned x=0;x<n;x++)for(unsigned y=0;y<n;y++){uint64_t l=pl${f.i}(S[x],S[y]),r=pr${f.i}(S[x],S[y]);` +
          `if(l!=r){printf("FALSECERT ${f.i} %llx %llx %llx %llx\\n",(unsigned long long)S[x],(unsigned long long)S[y],(unsigned long long)l,(unsigned long long)r);x=n;break;}}`);
      } else {
        const args = ["0ull", "0ull"];
        li.forEach((reg, j) => { args[abiIndex(arch, reg)] = result.counterexample.inputs["arg" + j] + "ull"; });
        lines.push(`{uint64_t l=pl${f.i}(${args}),r=pr${f.i}(${args});` +
          `if(l!=${result.counterexample.left}ull||r!=${result.counterexample.right}ull||l==r)` +
          `printf("BADCEX ${f.i} %llx %llx\\n",(unsigned long long)l,(unsigned long long)r);}`);
      }
    }
    lines.push("return 0;}");
    const hsrc = join(temp, key + "-h.c"), exe = join(temp, key + "-h");
    writeFileSync(hsrc, lines.join("\n") + "\n");
    sh("/usr/bin/clang", ["-arch", arch, "-O0", "-w", hsrc, obj, "-o", exe]);
    for (const line of sh(exe, []).split("\n").filter(Boolean)) {
      const [kind, i] = line.split(" ");
      const f = fns[Number(i)];
      const row = { build: key, pair: Number(i), line, left: f.left, right: f.right };
      (kind === "FALSECERT" ? summary.falseCertificates : summary.badCounterexamples).push(row);
    }
    counts.nativeChecks = toRun.length;
    summary.builds[key] = counts;
    console.log(key, JSON.stringify(counts));
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
console.log(JSON.stringify({ totals: summary.totals, falseCertificates: summary.falseCertificates.length,
  badCounterexamples: summary.badCounterexamples.length }));
for (const row of [...summary.falseCertificates, ...summary.badCounterexamples].slice(0, 8)) console.log(row);
if (out && out !== "-") writeFileSync(out, JSON.stringify(summary, null, 2) + "\n");
if (summary.falseCertificates.length || summary.badCounterexamples.length) process.exitCode = 1;
