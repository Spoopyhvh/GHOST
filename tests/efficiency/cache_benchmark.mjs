// GHOST 9.2 cache benchmark on larger approved projects.
//
// Projects: the bundled open-source libcapstone.5.dylib (16.9 MB report,
// 32,768-instruction budget) and the synthetic 162-function executable.
// Each operation is timed from the client in three states:
//   cold      cache cleared, fresh server (worker spawn, report parse, compute)
//   warmNew   fresh server, persisted cache (a new Codex session)
//   warmSame  same server, repeated request
// Usage: node tests/efficiency/cache_benchmark.mjs [out.json]
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const out = process.argv[2] ?? "dist/v92/cache-benchmark.json";
const fx = buildFixture({ prefix: "ghost-cachebench-" });
const cap = fx.admin("approve", join(root, "libcapstone.5.dylib"));
const capReport = JSON.parse(await import("node:child_process").then(({ execFileSync }) =>
  execFileSync(join(root, "GhostCLI"), [join(root, "libcapstone.5.dylib")], { maxBuffer: 1 << 28, encoding: "utf8" })));
const capTargets = capReport.functions.filter((f) => f.semantic).slice(10, 18).map((f) => f.address);
const capHub = capReport.functions.map((f) => f.address)[40];

async function server() {
  const c = new Client({ name: "ghost-cachebench", version: "1" });
  const transport = new StdioClientTransport({ command: join(root, "GhostMCP"), args: ["--profile", "compact"],
    env: { ...fx.env, GHOST_REQUESTS_PER_MINUTE: "10000" }, stderr: "ignore" });
  await c.connect(transport);
  return c;
}
const ops = [
  ["overview libcapstone", "ghost_overview", { project: cap }],
  ["analyze 8 libcapstone functions", "ghost_analyze", { project: cap, targets: capTargets }],
  ["trace calls depth 3 libcapstone", "ghost_trace", { project: cap, target: capHub, scope: "calls", depth: 3 }],
  ["search all projects 'cs_'", "ghost_search", { query: "cs_" }],
  ["analyze 8 synthetic functions", "ghost_analyze", { project: fx.ids.large, targets: ["stage_10", "stage_20", "stage_30", "stage_40", "stage_50", "stage_60", "stage_70", "main"] }],
  ["compare synthetic v1/v2 binaries", "ghost_compare", { project: fx.ids.native, other: fx.ids.nativeV2 }],
];
async function timeEach(c) {
  const rows = {};
  for (const [label, name, args] of ops) {
    const t = performance.now();
    const r = await c.callTool({ name, arguments: args });
    if (r.isError) throw Error(label + ": " + r.content[0].text);
    rows[label] = { ms: Math.round((performance.now() - t) * 10) / 10, bytes: Buffer.byteLength(r.content[0].text) };
  }
  return rows;
}
// Repeat the cycle and take medians to reduce scheduling noise.
const cycles = 5;
const samples = { cold: [], warmNew: [], warmSame: [] };
for (let i = 0; i < cycles; i++) {
  fx.admin("cache-clear");
  let c = await server();
  samples.cold.push(await timeEach(c));
  samples.warmSame.push(await timeEach(c));
  await c.close();
  c = await server();
  samples.warmNew.push(await timeEach(c));
  await c.close();
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const rows = ops.map(([label]) => {
  const m = (k) => median(samples[k].map((s) => s[label].ms));
  return { operation: label, coldMs: m("cold"), warmNewSessionMs: m("warmNew"), warmSameSessionMs: m("warmSame"),
    bytes: samples.cold[0][label].bytes, warmNewSpeedup: Math.round((m("cold") / m("warmNew")) * 10) / 10 };
});
const stats = JSON.parse(fx.admin("cache-stats"));
const result = { generated: new Date().toISOString(), cycles, libcapstoneReportBytes: JSON.stringify(capReport).length, rows,
  totals: { coldMs: Math.round(rows.reduce((s, r) => s + r.coldMs, 0)), warmNewSessionMs: Math.round(rows.reduce((s, r) => s + r.warmNewSessionMs, 0)),
    warmSameSessionMs: Math.round(rows.reduce((s, r) => s + r.warmSameSessionMs, 0)) }, cache: stats };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result, null, 1));
console.table(rows);
console.log(JSON.stringify({ totals: result.totals, cache: { entries: stats.entries, valueBytes: stats.valueBytes, kinds: stats.kinds } }));
