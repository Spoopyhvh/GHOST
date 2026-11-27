import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const temp = mkdtempSync(join(tmpdir(), "ghost-byte-proof-"));
const env = { ...process.env, GHOST_STORE: join(temp, "projects") };
const client = new Client({ name: "ascension-byte-proof", version: "1" });
const invoke = (exe, args) => execFileSync(exe, args, { env, encoding: "utf8", timeout: 10000 }).trim();
try {
  const targets = ["arm64", "x86_64"].map((arch) => {
    const path = join(temp, arch + ".o");
    invoke("/usr/bin/clang", ["-arch", arch, "-c", "fixtures/holdout/native_flags_and_bytes.S", "-o", path]);
    return {
      path,
      id: invoke(join(root, "ghost-project"), ["approve", path]),
      functions: JSON.parse(invoke(join(root, "GhostCLI"), [path])).functions,
    };
  });
  await client.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env }));
  const compare = async (right) => {
    const reply = await client.callTool({
      name: "ghost_proof_compare_functions",
      arguments: {
        project: targets[0].id, address: targets[0].functions.find((f) => f.name === "_held_splice").address,
        other: targets[1].id, otherAddress: targets[1].functions.find((f) => f.name === right).address,
        leftCarriers: ["x0", "x1"], rightCarriers: ["rdi", "rsi"],
      },
    });
    assert(!reply.isError, JSON.stringify(reply));
    return reply.structuredContent.data;
  };
  const match = await compare("_held_splice");
  assert.equal(match.status, "proven-equivalent", JSON.stringify(match));
  assert(match.left.stackAccesses.some((row) => row.valueBits === 8));
  assert.match(match.provenanceVerification, /Re-lifted approved source/);
  const difference = await compare("_held_splice_changed");
  assert.equal(difference.status, "proven-different", JSON.stringify(difference));
  const example = difference.counterexample;
  const a = BigInt(example.inputs.arg0), b = BigInt(example.inputs.arg1);
  assert.equal(BigInt(example.left), (a & 0xffffffffn) | ((b & 0xffffffffn) << 32n));
  assert.equal(BigInt(example.right), (a & 0xffffffff00000000n) | (b & 0xffffffffn));

  const source = join(temp, "oracle.c");
  writeFileSync(source, `
#include <stdint.h>
#include <stdio.h>
extern uint64_t held_splice(uint64_t,uint64_t), held_splice_changed(uint64_t,uint64_t);
int main(void) {
  uint64_t a=${example.inputs.arg0}ULL, b=${example.inputs.arg1}ULL;
  printf("%llx %llx\\n", (unsigned long long)held_splice(a,b),
         (unsigned long long)held_splice_changed(a,b));
}
`);
  for (const [idx, arch] of ["arm64", "x86_64"].entries()) {
    const oracle = join(temp, arch);
    invoke("/usr/bin/clang", ["-arch", arch, source, targets[idx].path, "-o", oracle]);
    assert.deepEqual(invoke(oracle, []).split(" ").map((s) => BigInt("0x" + s)),
      [BigInt(example.left), BigInt(example.right)]);
  }
  console.log(JSON.stringify({ equivalent: match.status, different: difference.status,
    matchedAuthoritativeLift: match.provenanceVerification,
    nativeReplayArchitectures: ["arm64", "x86_64"], counterexample: example }, null, 2));
} finally {
  await client.close();
  rmSync(temp, { recursive: true, force: true });
}
