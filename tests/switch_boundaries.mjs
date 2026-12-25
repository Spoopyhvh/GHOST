// A case target is navigation evidence. It cannot establish an argument or a return.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { compileScalar } from "../Sources/GhostExec/scalar.mjs";
import { signatureEvidence } from "../Sources/GhostIntelligence/signatures.mjs";
import { compareNativeProjections, scalarExpression } from "../Sources/GhostProof/native.mjs";
import { indexOf } from "../server/efficiency/common.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-case-evidence-"));
try {
  const source = join(dir, "case.s"), lib = join(dir, "case.dylib");
  writeFileSync(source, `.intel_syntax noprefix
.text
.globl _leaf
_leaf:
 mov rax,rdi
 add rax,1
 ret
.globl _choose
_choose:
 dec edi
 cmp edi,2
 ja Ldefault
 lea rax,[rip+Ltable]
 movsxd rcx,dword ptr [rax+rdi*4]
 add rcx,rax
 jmp rcx
Lfirst:
 mov eax,dword ptr [rsi]
 add eax,dword ptr [rsi+4]
 ret
Lsecond:
 mov edi,42
 call _leaf
 ret
Ldefault:
 mov edi,7
 call _leaf
 ret
.p2align 2
Ltable:
 .long Lfirst-Ltable, Lsecond-Ltable, Lfirst-Ltable
.globl _forward
_forward:
 call _choose
 ret
`);
  execFileSync("clang", ["-arch", "x86_64", "-dynamiclib", source, "-o", lib]);
  const read = (...args) => JSON.parse(execFileSync(process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI"), [lib, ...args]));
  for (const report of [read(), read("--best-effort")]) {
    const byName = (name) => report.functions.find((f) => f.name === name);
    const choose = byName("_choose"), leaf = byName("_leaf"), index = indexOf(report);
    assert.equal(choose.semantic.status, "partial");
    assert.equal(choose.cfg.edges.filter((e) => e.kind === "case").length, 2);
    assert.equal(leaf.semantic.status, "modeled");
    assert.throws(() => compileScalar(report, choose.address), /fully modeled/);
    assert.throws(() => scalarExpression(choose, []), /fully modeled/);
    const guarded = structuredClone(report);
    const partial = guarded.functions.find((f) => f.address === choose.address);
    Object.defineProperty(partial.semantic, "ir", { get() { throw Error("traversed partial IR"); } });
    assert.throws(() => scalarExpression(partial, []), /fully modeled/);
    assert.throws(() => compileScalar(guarded, partial.address), /fully modeled/);
    assert.equal((await compareNativeProjections(choose, choose, [], [])).status, "unsupported");
    assert(!signatureEvidence(report, choose, index).rows.some((r) => r.kind === "callee-entry-use"));
    const view = signatureEvidence(report, leaf, index);
    assert.equal(view.incomingReferences, 2);
    // The default is reached by a direct JA. Only the case relies on table data.
    const argWrites = view.rows.filter((r) => r.kind === "direct-call").map((r) =>
      index.insByAddr.get(r.writes[0].at).operands);
    assert.deepEqual(argWrites, ["edi, 7"]);
    assert(view.rows.some((r) => r.kind === "callee-entry-use" && r.carrier === "rdi"));
  }
  const functions = read().functions;
  const types = (name) => read("--types", functions.find((f) => f.name === name).address);
  assert(types("_leaf").signature.prototype);
  const blocked = types("_choose");
  assert.equal(blocked.status, "unavailable");
  assert(!blocked.signature && !blocked.candidates?.length);
  // The two loads in the first case must not type a forwarding caller either.
  const wrapper = types("_forward");
  assert.deepEqual(wrapper.parameterHints, []);
  assert.deepEqual(wrapper.referencedDeclarations, []);
  // Check both public signature summaries as well as the evidence reader.
  const env = { ...process.env, GHOST_STORE: join(dir, "store") };
  const project = execFileSync(resolve("dist/ghost-project"), ["approve", lib], { env, encoding: "utf8" }).trim();
  const address = functions.find((f) => f.name === "_choose").address;
  const target = functions.find((f) => f.name === "_leaf").address;
  for (const profile of ["full", "compact"]) {
    const client = new Client({ name: "switch-boundaries", version: "1" });
    try {
      await client.connect(new StdioClientTransport({
        command: resolve("dist/GhostMCP"), args: ["--profile", profile], env, stderr: "ignore",
      }));
      const get = async (name, args) => {
        const result = await client.callTool({ name, arguments: { project, ...args } });
        assert(!result.isError, JSON.stringify(result.content));
        return profile === "full" ? result.structuredContent.data : JSON.parse(result.content[0].text);
      };
      if (profile === "full") {
        const sig = await get("ghost_get_function_signature", { address });
        assert.deepEqual(sig.inputs, []);
        assert.equal(sig.valueBits, null);
        assert.equal(sig.returnProjection, null);
        assert.deepEqual((await get("ghost_get_function_signature", { address: target })).inputs, ["rdi"]);
      } else {
        const result = await get("ghost_analyze", { targets: [address] });
        assert.deepEqual(result.functions[0].sig, { inputs: [], valueBits: null, projection: null });
        const hits = await get("ghost_search", { query: "_choose", semantic: ["returns64"] });
        assert.equal(hits.total, 0);
        const { items } = await get("ghost_evidence", { refs: ["signature:" + target] });
        assert.equal(items[0].rows.filter((r) => r.kind === "direct-call").length, 1);
      }
    } finally {
      await client.close();
    }
  }
  console.log("PASS switch edges excluded from proof, execution, call-site evidence and type propagation");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
