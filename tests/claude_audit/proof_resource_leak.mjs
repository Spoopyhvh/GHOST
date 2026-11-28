// GHOST 9.1 audit regressions CA-02 and CA-08. A long-lived GhostMCP server must keep
// answering proof requests. Each Z3 proof context occupied ~8 MiB of WASM heap
// that was never reclaimed, so a reused worker aborted at the 2 GiB limit
// after roughly 250 proofs and later requests stalled until the 10 s timeout.
// Separately, z3-solver finalizers racing a solver thread aborted the whole
// server ("corrupted its heap memory area") in 5 of 8 bursts of 100 proofs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const rounds = Number(process.argv[2] ?? 1500);
const root = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const temp = mkdtempSync(join(tmpdir(), "ghost-ca02-"));
const env = { ...process.env, GHOST_STORE: join(temp, "store"), GHOST_REQUESTS_PER_MINUTE: "10000" };
const client = new Client({ name: "claude-audit-ca02", version: "1" });
const started = Date.now();
let slowest = 0;
try {
  await client.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env, stderr: "ignore" }));
  for (let i = 0; i < rounds; i++) {
    const k = "0x" + ((i % 250) + 1).toString(16);
    const t = Date.now();
    const reply = await client.callTool({ name: "ghost_proof_compare_expressions", arguments: {
      width: 64, inputs: ["a", "b"], left: ["mul", ["add", "a", k], "b"],
      right: ["add", ["mul", "a", "b"], ["mul", k, "b"]] } });
    slowest = Math.max(slowest, Date.now() - t);
    assert(!reply.isError, `request ${i} failed: ${JSON.stringify(reply.structuredContent)}`);
    assert.equal(reply.structuredContent.data.status, "proven-equivalent");
  }
  console.log(JSON.stringify({ test: "CA-02 proof worker heap", requests: rounds,
    seconds: (Date.now() - started) / 1000, slowestMs: slowest }));
  assert(slowest < 8000, "a proof request approached the worker timeout");
  console.log("PASS a long-lived GhostMCP server answered every proof request without exhausting Z3 memory");
} finally {
  await client.close().catch(() => {});
  rmSync(temp, { recursive: true, force: true });
}
