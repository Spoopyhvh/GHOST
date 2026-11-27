// Measure warm client-visible round trips for six constituent reads and their
// compound alternative. This fixture has one shared record in the selected function.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const resources = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const store = mkdtempSync(join(tmpdir(), "ghost-context-latency-"));
const env = { ...process.env, GHOST_STORE: store };
const admin = (...args) =>
  execFileSync(join(resources, "ghost-project"), args, {
    env,
    encoding: "utf8",
  }).trim();
const client = new Client({ name: "ghost-context-latency", version: "1" });
try {
  const project = admin("approve", "fixtures/joins-arm64.o");
  const fn = JSON.parse(admin("inspect", project)).functions[0];
  const { address, end } = fn;
  const evidence = JSON.parse(
    admin("evidence-capture", project, address, "arithmetic fixture", "local"),
  );
  admin("evidence-share", project, evidence.id, "on");
  await client.connect(
    new StdioClientTransport({
      command: join(resources, "GhostMCP"),
      args: ["--function-context"],
      env,
    }),
  );
  async function get(name, args) {
    const response = await client.callTool({
      name: "ghost_" + name,
      arguments: { project, ...args },
    });
    assert(!response.isError, JSON.stringify(response));
    return response.structuredContent.data;
  }
  const sample = {};
  async function separate() {
    const digest = await get("verify_project_integrity", {});
    const assembly = await get("disassemble", { address, end, limit: 8 });
    const pseudo = await get("decompile", { address, limit: 8 });
    const cfg = await get("get_cfg", { address, limit: 8 });
    const diagnostics = await get("get_decompilation_diagnostics", {
      address,
      limit: 8,
    });
    const records = await get("list_evidence", { limit: 8 });
    return [
      digest.sha256,
      assembly.items.map((i) => i.bytes),
      pseudo.items.map((i) => i.text),
      cfg.edges,
      diagnostics.total,
      records.items.map((i) => i.id),
    ];
  }
  async function combined() {
    const ctx = await get("get_function_context", { address, limit: 8 });
    return [
      ctx.snapshot.sourceSha256,
      ctx.instructions.items.map((i) => i.bytes),
      ctx.pseudocode.items.map((i) => i.text),
      ctx.edges.items,
      ctx.diagnostics.total,
      ctx.evidence.items.map((i) => i.id),
    ];
  }
  assert.deepEqual(await separate(), await combined());
  const expected = await combined();
  const trials = { separate: [], combined: [] };
  for (let trial = 0; trial < 15; trial++) {
    for (const method of trial % 2
      ? ["combined", "separate"]
      : ["separate", "combined"]) {
      const start = performance.now();
      const data = await (method === "combined" ? combined() : separate());
      const elapsed = performance.now() - start;
      assert.deepEqual(data, expected);
      trials[method].push(Number(elapsed.toFixed(3)));
    }
  }
  for (const [method, values] of Object.entries(trials)) {
    const sorted = values.toSorted((a, b) => a - b);
    sample[method] = {
      medianMs: sorted[7],
      p90Ms: sorted[13],
      minMs: sorted[0],
      maxMs: sorted[14],
      samplesMs: values,
    };
  }
  console.log(
    JSON.stringify(
      {
        metric:
          "Warm SDK stdio time for matching selected fields in a six-read sequential workflow",
        fixture: "fixtures/joins-arm64.o",
        pairs: 15,
        order: "alternating",
        separateRoundTrips: 6,
        combinedRoundTrips: 1,
        qualifications:
          "Both workflows used one warmed server and one small fixture. The ordinary operations also return other fields. Clients able to dispatch in parallel have a different cost model.",
        results: sample,
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
  rmSync(store, { recursive: true, force: true });
}
