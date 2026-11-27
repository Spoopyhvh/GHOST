import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function exerciseV8(client, admin) {
  const folder = mkdtempSync(join(tmpdir(), "ghost-stack-mcp-"));
  try {
    const approvals = [];
    for (const [arch, frame] of [["arm64", "-fomit-frame-pointer"], ["x86_64", "-fno-omit-frame-pointer"]]) {
      const file = join(folder, arch + ".o");
      execFileSync("/usr/bin/clang", [
        "-arch", arch, "-O2", frame, "-fno-stack-protector", "-c",
        "fixtures/native_stack.c", "-o", file,
      ], { timeout: 15000 });
      const project = admin("approve", file);
      const snapshot = JSON.parse(admin("inspect", project));
      const address = snapshot.functions.find((fn) => fn.name === "_stack_wide").address;
      approvals.push({ project, address });
    }
    const [a, b] = approvals;
    const args = {
      ...a, other: b.project, otherAddress: b.address,
      leftCarriers: ["x0", "x1"], rightCarriers: ["rdi", "rsi"],
    };
    const call = (tool, parameters) => client.callTool({
      name: "ghost_" + tool,
      arguments: parameters,
    });
    const proof = await call("proof_compare_functions", args);
    assert(!proof.isError, JSON.stringify(proof));
    assert.equal(proof.structuredContent.data.status, "proven-equivalent");
    assert(proof.structuredContent.data.left.stackAccesses.some((row) => row.operation === "load64"));
    const memory = await call("get_memory_dependencies", a);
    assert(!memory.isError, JSON.stringify(memory));
    assert(memory.structuredContent.data.items.some((row) =>
      row.width === 64 && row.reachingDefinitions.some((d) => d.operation === "store64")));
    admin("revoke", b.project);
    assert((await call("proof_compare_functions", args)).isError);
    admin("revoke", a.project);
    console.log("PASS existing MCP proof and memory tools cover promoted 64-bit stack slots and enforce both project grants");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
