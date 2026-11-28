import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { signatureEvidence } from "../Sources/GhostIntelligence/signatures.mjs";
import { indexOf } from "../server/efficiency/common.mjs";

const tmp = mkdtempSync(join(tmpdir(), "ghost-signatures-"));
const env = { ...process.env, GHOST_STORE: join(tmp, "store") };
const client = new Client({ name: "titan-signatures", version: "1" });
const archInputs = {
  arm64: {
    target: "add x0,x0,x1",
    main: ["mov w0,#3", "mov x1,#4", "mov x1,#5", "bl _leaf",
      "mov x0,#9", "fmov d0,x0", "mov w1,#7", "bl _leaf",
      "mov x0,#1", "cbz x1,Ljoin", "mov x0,#2", "Ljoin:", "mov x1,#3", "bl _leaf"],
    carriers: ["x0", "x1"]
  },
  x86_64: {
    target: "mov rax,rdi\nadd rax,rsi",
    main: ["mov edi,3", "mov rsi,4", "mov rsi,5", "call _leaf",
      "mov rdi,9", "mov dil,1", "mov esi,7", "call _leaf",
      "mov rdi,1", "test rsi,rsi", "jz Ljoin", "mov rdi,2", "Ljoin:", "mov rsi,3", "call _leaf"],
    carriers: ["rdi", "rsi"]
  },
};
try {
  await client.connect(new StdioClientTransport({ command: resolve("dist/GhostMCP"), args: ["--profile", "compact"], env }));
  for (const [arch, {target, main, carriers}] of Object.entries(archInputs)) {
    const src = join(tmp, arch + ".s"), image = join(tmp, arch);
    writeFileSync(src, [arch === "x86_64" ? ".intel_syntax noprefix" : "", ".text", ".globl _leaf",
      "_leaf:", target, "ret", ".globl _main", "_main:", ...main, "ret"].join("\n") + "\n");
    execFileSync("clang", ["-arch", arch, src, "-o", image]);
    const report = JSON.parse(execFileSync(process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI"), [image]));
    const leaf = report.functions.find((f) => f.name === "_leaf");
    const view = signatureEvidence(report, leaf, indexOf(report));
    assert.equal(view.incomingReferences, 3);
    assert.equal(view.sitesWithEvidence, 3);
    assert.equal(view.sourceArity, "unknown");
    assert.equal(view.variadic, "unknown");
    const reads = view.rows.filter((r) => r.kind === "callee-entry-use");
    assert.deepEqual(reads.map((r) => r.carrier).sort(), carriers.slice().sort());
    const sites = view.rows.filter((r) => r.kind === "direct-call");
    assert.deepEqual(sites.map((s) => s.writes.map((w) => [w.carrier, w.writtenBits])),
      [[[carriers[1],64],[carriers[0],32]],[[carriers[1],32]],[[carriers[1],64]]]);
    assert.match(sites[1].backwardBoundary, /unmodeled|incomplete/);
    assert.equal(sites[2].backwardBoundary, "block-entry");
    const defining = report.instructions.find((i) => i.address === sites[0].writes[0].at);
    assert.match(defining.operands, /5$/);
    const invalid = structuredClone(report);
    invalid.instructions.find((i) => i.address === sites[0].at).target = "0x0";
    const badLeaf = invalid.functions.find((f) => f.name === "_leaf");
    badLeaf.semantic.ssa.push(badLeaf.semantic.ssa[0]);
    const bad = signatureEvidence(invalid, badLeaf, indexOf(invalid));
    assert.equal(bad.sitesWithEvidence, 2);
    assert(!bad.rows.some((r) => r.kind === "callee-entry-use"));
    invalid.info.abiHint = "unknown";
    assert.equal(signatureEvidence(invalid,badLeaf,indexOf(invalid)).status,"unknown-abi");

    const project = execFileSync(resolve("dist/ghost-project"), ["approve", image], { env, encoding:"utf8" }).trim();
    const fetched = [];
    let offset = 0;
    do {
      const result = await client.callTool({name:"ghost_evidence",arguments:{project,
        refs:["signature:"+leaf.address],offset,limit:1,detail:"brief"}});
      assert(!result.isError,JSON.stringify(result.content));
      const data = JSON.parse(result.content[0].text).items[0];
      assert.equal(data.kind,"abi-carrier-evidence");
      assert.equal(data.total,view.rows.length);
      fetched.push(...data.rows);
      offset=data.next;
    } while (offset !== null);
    assert.deepEqual(fetched, view.rows);
  }
  console.log("PASS 2 linked binaries, 6 direct sites, W/E zero-extension widths, last writes, opaque/partial/CFG barriers, malformed evidence, Compact paging");
} finally {
  await client.close();
  rmSync(tmp, {recursive:true,force:true});
}
