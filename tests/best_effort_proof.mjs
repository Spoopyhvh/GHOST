// Proof capture re-lifts without best-effort output. That must not change any
// proof answer, and best-effort output must never become proof evidence.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { captureVerifier } from "../server/proof-capture.mjs";
import { compareNativeProjections } from "../Sources/GhostProof/native.mjs";

const root = resolve(process.env.GHOST_AUDIT_ROOT || ".");
const cli = process.env.GHOST_TEST_CLI || join(root, "dist", "GhostCLI");
const folder = mkdtempSync(join(tmpdir(), "ghost-best-effort-proof-"));
const env = { ...process.env, GHOST_STORE: join(folder, "temp-store") };
const programs = {
  arm64: {
    carrier: ["x0"],
    text: [
      ".globl _plus,_plus_again,_double,_unknown,_calls\n.p2align 2",
      "_plus: add x0,x0,#1\n ret",
      "_plus_again: mov x8,#1\n add x0,x0,x8\n ret",
      "_double: add x0,x0,x0\n ret",
      "_unknown: rbit x0,x0\n ret",
      "_calls: stp x29,x30,[sp,#-16]!\n bl _extern\n ldp x29,x30,[sp],#16\n ret",
    ],
  },
  x86_64: {
    carrier: ["rdi"],
    text: [
      ".intel_syntax noprefix\n.globl _plus,_plus_again,_double,_unknown,_calls",
      "_plus: mov rax,rdi\n add rax,1\n ret",
      "_plus_again: mov r8,1\n mov rax,rdi\n add rax,r8\n ret",
      "_double: mov rax,rdi\n add rax,rdi\n ret",
      "_unknown: mov rax,rdi\n bswap rax\n ret",
      "_calls: push rbp\n call _extern\n pop rbp\n ret",
    ],
  },
};
const answer = async (work) => {
  try { return { result: await work() }; } catch (error) { return { error: error.message }; }
};
let db, compared = 0;
const statuses = {};
try {
  for (const [arch, { carrier, text }] of Object.entries(programs)) {
    const source = join(folder, arch + ".s"), binary = join(folder, arch + ".o");
    writeFileSync(source, text.join("\n") + "\n");
    execFileSync("/usr/bin/clang", ["-arch", arch, "-c", source, "-o", binary]);
    const read = (...extra) =>
      JSON.parse(execFileSync(cli, [binary, "auto", "0", "32768", ...extra], { maxBuffer: 64 * 1024 * 1024 }));
    const full = read("--best-effort"), evidence = read("--evidence-only");
    assert.deepEqual(read(), evidence);
    const bodies = full.functions.filter((f) => f.semantic.bestEffort);
    assert.deepEqual(bodies.map((f) => f.name).sort(), ["_calls", "_unknown"]);
    assert(!JSON.stringify(evidence).includes("bestEffort"));
    const stripped = structuredClone(full);
    for (const f of stripped.functions) delete f.semantic.bestEffort;
    assert.deepEqual(stripped, evidence);

    const lift = (report, i) => ({ ...report.functions[i], architecture: report.info.architecture });
    for (let i = 0; i < full.functions.length; i++)
      for (let j = 0; j < full.functions.length; j++) {
        const run = (report) =>
          answer(() => compareNativeProjections(lift(report, i), lift(report, j), carrier, carrier, []));
        const a = await run(full), b = await run(evidence);
        assert.deepEqual(a, b, `${arch} ${full.functions[i].name} ${full.functions[j].name}`);
        const status = a.result?.status ?? "rejected";
        statuses[status] = (statuses[status] ?? 0) + 1;
        if (bodies.includes(full.functions[i]) || bodies.includes(full.functions[j]))
          assert(!String(status).startsWith("proven"), "best-effort output reached a proof");
        compared++;
      }

    // The saved report has best-effort output; the independent re-lift has
    // none. Modeled functions still verify and the others are still refused.
    const id = execFileSync(join(root, "dist", "ghost-project"), ["approve", binary], { env, encoding: "utf8" }).trim();
    db = new DatabaseSync(join(env.GHOST_STORE, "projects.sqlite3"));
    const stored = JSON.parse(db.prepare("SELECT report FROM projects WHERE id=?").get(id).report);
    // The app saves reports without best-effort output. Older or full exports
    // may hold it, so check against a report that does.
    assert(!JSON.stringify(stored).includes("bestEffort"));
    const saved = { ...stored, functions: full.functions };
    assert(saved.functions.some((f) => f.semantic.bestEffort?.status === "available"));
    const verify = captureVerifier(db, (report, address) => report.functions.find((f) => f.address === address));
    for (const f of saved.functions)
      if (f.semantic.status === "modeled")
        assert.deepEqual(verify(id, saved, f.address), lift(full, full.functions.findIndex((g) => g.address === f.address)));
      else
        assert.throws(() => verify(id, saved, f.address), /fully modeled/);
    db.close();
    db = undefined;
  }
  assert(statuses["proven-equivalent"] && statuses["proven-different"], JSON.stringify(statuses));
  console.log(`PASS proof answers identical with and without best-effort output in ${compared} comparisons`, statuses);
} finally {
  db?.close();
  rmSync(folder, { recursive: true, force: true });
}
