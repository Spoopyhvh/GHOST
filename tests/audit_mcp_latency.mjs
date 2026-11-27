import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

if (process.argv.length !== 4) throw Error("Supply baseline and candidate build directories");
const dir = mkdtempSync(join(tmpdir(), "ghost-mcp-latency-"));
const builds = [];
try {
  for (const [i,path] of process.argv.slice(2).entries()) {
    const root = resolve(path, "dist");
    const env = { ...process.env, GHOST_STORE: join(dir, String(i)) };
    const project = execFileSync(join(root, "ghost-project"), ["approve", resolve("fixtures/joins-arm64.o")], { env, encoding: "utf8" }).trim();
    const client = new Client({ name: "timing", version: "1" });
    builds.push({ client, project, samples: [] });
    await client.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), env, stderr: "ignore" }));
  }
  for (let trial = 0; trial < 42; trial++) {
    for (const i of [trial % 2, 1 - trial % 2]) {
      const b = builds[i];
      const start = performance.now();
      const r = await b.client.callTool({ name: "ghost_get_cfg", arguments: { project: b.project, address: "0x0" } });
      const elapsed = performance.now() - start;
      assert(!r.isError && r.structuredContent.data.nodes.length === 4);
      if (trial > 0) b.samples.push(elapsed);
    }
  }
  const summary = builds.map(({ samples }) => {
    const sorted = samples.toSorted((a,b)=>a-b);
    return { count: sorted.length, medianMs: sorted[20], p95Ms: sorted[38], minMs: sorted[0], maxMs: sorted.at(-1) };
  });
  console.log(JSON.stringify({ operation: "stdio ghost_get_cfg, 4-block fixture, warm persistent session", baseline: summary[0], candidate: summary[1] }, null, 2));
} finally {
  await Promise.all(builds.map((b) => b.client.close()));
  rmSync(dir, { recursive: true, force: true });
}
