import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { exerciseEvidence } from "./evidence-protocol.mjs";

export async function exerciseV45(client, admin, store) {
  await exerciseEvidence(client, admin);
  async function call(name, args, allowed = true) {
    const response = await client.callTool({
      name: "ghost_" + name,
      arguments: args,
    });
    assert.equal(Boolean(response.isError), !allowed, JSON.stringify(response));
    return response.structuredContent?.data;
  }
  const original = admin("approve", "fixtures/joins-arm64.o");
  const args = { project: original, address: "0x0" };
  const behavior = await call("analyze_function_behavior", args);
  assert.equal(behavior.metrics.blocks, 4);
  assert.equal(behavior.effects.machinePurity, "undetermined");
  const anchor = { kind: "definition", id: "in_w0" };
  assert(
    (await call("trace_dataflow_forward", { ...args, anchor, mode: "all" }))
      .items.length,
  );
  assert(
    (
      await call("trace_dataflow_backward", {
        ...args,
        anchor: { kind: "instruction", address: "0x14" },
      })
    ).items.length,
  );
  assert(
    (await call("get_dependency_graph", { ...args, limit: 1 })).next !== null,
  );
  assert.equal((await call("get_memory_dependencies", args)).function, "0x0");

  const relocated = resolve(store, "second-joins.o");
  writeFileSync(
    relocated,
    Buffer.concat([readFileSync("fixtures/joins-arm64.o"), Buffer.of(0)]),
  );
  const second = admin("save", relocated);
  assert.throws(() => admin("atlas-index", second));
  admin("grant", second);
  admin("atlas-index", original);
  admin("atlas-index", second);
  assert(
    (await call("atlas_search", { prefix: "_choo" })).items.some(
      (row) => row.project === second,
    ),
  );
  assert(
    (await call("atlas_find_similar_functions", args)).items.some(
      (row) => row.project === second && row.evidence === "bytes",
    ),
  );
  admin("revoke", second);
  assert(
    (await call("atlas_search", { prefix: "_choo" })).items.every(
      (row) => row.project !== second,
    ),
  );

  const proof = JSON.parse(readFileSync("fixtures/proof/distributivity.json"));
  assert.equal(
    (await call("proof_compare_expressions", proof)).status,
    "proven-equivalent",
  );
  const tree = JSON.parse(readFileSync("fixtures/proof/signedness.json"));
  assert.equal((await call("sym_explore_decision_tree", tree)).pruned, 1);
  const objects = ["arm64", "x86_64"].map((arch) => {
    const path = resolve(store, arch + "-proof.o");
    execFileSync("clang", [
      "-arch",
      arch,
      "-c",
      "fixtures/native_widths.S",
      "-o",
      path,
    ]);
    return admin("approve", path);
  });
  const comparison = {
    project: objects[0],
    address: "0x0",
    other: objects[1],
    otherAddress: "0x0",
    leftCarriers: ["x0", "x1"],
    rightCarriers: ["rdi", "rsi"],
  };
  const equivalent = await call("proof_compare_functions", comparison);
  assert.equal(equivalent.status, "proven-equivalent");
  assert(equivalent.left.evidence.length);
  admin("revoke", objects[1]);
  await call("proof_compare_functions", comparison, false);

  const js = admin("approve", "fixtures/javascript.js", "javascript");
  assert.equal(
    (await call("language_get_info", { project: js })).info.kind,
    "javascript",
  );
  assert.equal(
    (await call("language_list_functions", { project: js })).total,
    2,
  );
  assert(
    (
      await call("language_get_records", {
        project: js,
        view: "transformations",
      })
    ).items.some((row) => row.replacement === "(20)"),
  );
  const wasm = resolve(store, "lab.wasm");
  execFileSync("clang", [
    "--target=wasm32",
    "-O2",
    "-c",
    "fixtures/wasm_lab.c",
    "-o",
    wasm,
  ]);
  const wasmId = admin("approve", wasm, "wasm");
  assert.equal(
    (await call("language_get_info", { project: wasmId })).info.version,
    1,
  );
  const procedures = await call("language_list_functions", { project: wasmId });
  const wasmFunction = procedures.items.find((row) => !row.imported);
  assert(
    (
      await call("language_get_records", {
        project: wasmId,
        view: "instructions",
        functionId: wasmFunction.id,
      })
    ).items.length,
  );
  admin("revoke", wasmId);
  await call("language_get_info", { project: wasmId }, false);
  console.log(
    "Passed 5.0 behavior slices, published evidence, Atlas privacy, Z3 proofs, cross-ISA equivalence and static language tools",
  );
}
