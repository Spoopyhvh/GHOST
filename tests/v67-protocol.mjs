import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { exerciseKnowledge } from "./knowledge-protocol.mjs";

export async function exerciseV67(client, admin) {
  async function call(name, args = {}, allowed = true) {
    const result = await client.callTool({ name: "ghost_" + name, arguments: args });
    assert.equal(Boolean(result.isError), !allowed, JSON.stringify(result));
    return result.structuredContent?.data;
  }
  const project = admin("approve", "fixtures/branches-arm64", "auto", "0", "16384");
  const snapshot = JSON.parse(admin("inspect", project));
  const instruction = snapshot.instructions[0];
  const plan = await call("vm_get_memory_map", { project, limit: 1 });
  assert.equal(plan.items.length, 1);
  assert(plan.mappedBytes > 0);
  const args = { project, address: instruction.address, length: instruction.size };
  assert.equal((await call("vm_translate_image_address", args)).fileOffset, instruction.offset);
  admin("revoke", project);
  await call("vm_translate_image_address", args, false);
  const spec = JSON.parse(readFileSync("fixtures/proof/memory-disjoint.json"));
  const memory = await call("proof_compare_memory_effects", { spec });
  assert.equal(memory.status, "proven-equivalent");
  assert.equal(memory.aliases[0].status, "disjoint");
  const capabilities = await call("get_engine_capabilities");
  assert(capabilities.architectures.some((row) => row.name === "riscv64"));
  for (const [kind, path] of [["python", "fixtures/python/scope311.pyc"], ["jvm", "fixtures/jvm/scope17.class"]]) {
    const project = admin("approve", path, kind);
    assert.equal((await call("language_get_info", { project })).info.kind, kind);
    const fns = await call("language_list_functions", { project, limit: 1 });
    const code = await call("language_get_records", {
      project, functionId: fns.items[0].id, view: "instructions", limit: 1,
    });
    assert.equal(code.items.length, 1);
    assert(Number.isInteger(code.items[0].fileOffset));
    if (kind === "jvm") {
      const guarded = await call("language_list_functions", { project, query: "guarded" });
      const result = await call("language_get_records", {
        project, functionId: guarded.items[0].id, view: "pseudocode", limit: 1,
      });
      assert.equal(result.status, "unavailable");
      assert(result.reason);
      assert.deepEqual(result.items, []);
    }
    admin("revoke", project);
    await call("language_get_info", { project }, false);
  }
  console.log("Passed bounded image translation, symbolic array proof, capabilities, and approved CPython/JVM MCP workflows");
  await exerciseKnowledge(client, admin);
}
