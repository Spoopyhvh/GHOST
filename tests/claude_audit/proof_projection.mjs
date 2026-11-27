// GHOST 9.1 audit regression CA-01. A low 32-bit projection of a 64-bit
// return register must never certify two different functions as equivalent.
// Exercises the production MCP tool, then replays every counterexample in
// native code on both architectures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const temp = mkdtempSync(join(tmpdir(), "ghost-ca01-"));
const env = { ...process.env, GHOST_STORE: join(temp, "projects") };
const run = (exe, args) => execFileSync(exe, args, { env, encoding: "utf8", timeout: 20000 }).trim();
const client = new Client({ name: "claude-audit-ca01", version: "1" });
const results = [];
try {
  const target = {};
  for (const arch of ["arm64", "x86_64"]) {
    const object = join(temp, arch + ".o");
    run("/usr/bin/clang", ["-arch", arch, "-c", `fixtures/claude_audit/proof_projection_${arch}.S`, "-o", object]);
    target[arch] = { object, id: run(join(root, "ghost-project"), ["approve", object]),
      functions: JSON.parse(run(join(root, "GhostCLI"), [object])).functions };
  }
  await client.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env }));
  const at = (arch, name) => target[arch].functions.find((f) => f.name === "_" + name);
  const compare = async (la, ln, ra, rn) => {
    const left = at(la, ln), right = at(ra, rn);
    const reply = await client.callTool({ name: "ghost_proof_compare_functions", arguments: {
      project: target[la].id, address: left.address, other: target[ra].id, otherAddress: right.address,
      leftCarriers: left.semantic.inputs, rightCarriers: right.semantic.inputs } });
    assert(!reply.isError, JSON.stringify(reply));
    return reply.structuredContent.data;
  };
  // Native replay of a counterexample on the architecture that owns each side.
  // Carrier i (solver input "arg<i>") lives in the ABI register it names.
  const abi = { arm64: ["0", "1", "2"], x86_64: ["di", "si", "dx"] };
  const replay = (arch, name, inputs, carriers) => {
    const src = join(temp, `replay-${arch}-${name}.c`), exe = join(temp, `replay-${arch}-${name}`);
    const args = ["0ULL", "0ULL", "0ULL"];
    carriers.forEach((reg, i) => {
      const slot = abi[arch].indexOf(reg.slice(1)); // x1/w1 -> "1", rdi/edi -> "di"
      assert(slot >= 0, "unexpected carrier " + reg);
      args[slot] = inputs["arg" + i] + "ULL";
    });
    writeFileSync(src, `#include <stdint.h>\n#include <stdio.h>\nextern uint64_t ${name}(uint64_t,uint64_t,uint64_t);\n` +
      `int main(void){printf("0x%llx\\n",(unsigned long long)${name}(${args.join(",")}));}\n`);
    run("/usr/bin/clang", ["-arch", arch, src, target[arch].object, "-o", exe]);
    return BigInt(run(exe, []));
  };
  const cases = [
    // [left arch, left fn, right arch, right fn, expected]
    ["arm64", "ident", "arm64", "lowonly", "proven-different"],
    ["arm64", "movfull", "arm64", "movlow", "proven-different"],
    ["x86_64", "ident", "x86_64", "lowonly", "proven-different"],
    ["arm64", "ident", "x86_64", "ident", "proven-equivalent"],
    ["arm64", "lowonly", "x86_64", "lowonly", "proven-equivalent"],
    ["arm64", "sum32", "arm64", "sum32b", "proven-equivalent"],
    ["arm64", "sum32", "x86_64", "sum32", "proven-equivalent"],
  ];
  for (const [la, ln, ra, rn, expected] of cases) {
    const result = await compare(la, ln, ra, rn);
    const row = { left: la + ":" + ln, right: ra + ":" + rn, expected, status: result.status };
    assert.equal(result.status, expected, JSON.stringify({ row, result }));
    if (result.status === "proven-different") {
      const { inputs, left, right } = result.counterexample;
      const nl = replay(la, ln, inputs, at(la, ln).semantic.inputs), nr = replay(ra, rn, inputs, at(ra, rn).semantic.inputs);
      assert.equal(nl, BigInt(left), `solver left value disagrees with native ${la}:${ln}`);
      assert.equal(nr, BigInt(right), `solver right value disagrees with native ${ra}:${rn}`);
      assert.notEqual(nl, nr, "replayed counterexample did not separate the functions natively");
      row.replay = { inputs, left: "0x" + nl.toString(16), right: "0x" + nr.toString(16) };
    }
    results.push(row);
  }
  console.log(JSON.stringify({ test: "CA-01 projection soundness", cases: results }, null, 2));
  console.log("PASS 32-bit projections never certify functions with different 64-bit returns; counterexamples replayed natively");
} finally {
  await client.close().catch(() => {});
  rmSync(temp, { recursive: true, force: true });
}
