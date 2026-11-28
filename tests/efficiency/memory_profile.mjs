// GHOST 9.2 memory attribution: run one request kind repeatedly on a fresh
// server and sample the server's resident memory.
// Usage: node tests/efficiency/memory_profile.mjs proof|analyze|search|legacy|mixed COUNT [out.json]
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const [kind = "proof", countArg = "3000", out] = process.argv.slice(2);
const count = Number(countArg);
const fx = buildFixture({ prefix: "ghost-mem-" });
const temp = mkdtempSync(join(tmpdir(), "ghost-mem-asm-"));
const object = join(temp, "arm64.o");
execFileSync("/usr/bin/clang", ["-arch", "arm64", "-c", "fixtures/claude_audit/proof_projection_arm64.S", "-o", object]);
const id = fx.admin("approve", object);
const fns = JSON.parse(execFileSync(join(root, "GhostCLI"), [object], { encoding: "utf8" })).functions;
const at = (n) => fns.find((f) => f.name === "_" + n).address;
const client = new Client({ name: "ghost-mem", version: "1" });
const transport = new StdioClientTransport({ command: join(root, "GhostMCP"), args: ["--profile", "full"],
  env: { ...fx.env, GHOST_REQUESTS_PER_MINUTE: "10000" }, stderr: "ignore" });
await client.connect(transport);
const rss = () => Math.round(Number(execFileSync("/bin/ps", ["-o", "rss=", "-p", String(transport.pid)], { encoding: "utf8" }).trim()) / 1024);
const call = (name, args) => client.callTool({ name, arguments: args }).then((r) => { if (r.isError) throw Error(r.content[0].text); });
const requests = {
  proof: (i) => call("ghost_compare", { project: id, address: at(i % 2 ? "ident" : "sum32"), otherAddress: at(i % 2 ? "lowonly" : "sum32b"), formal: true }),
  analyze: (i) => call("ghost_analyze", { project: fx.ids.large, targets: ["stage_" + (i % 160)] }),
  search: (i) => call("ghost_search", { query: "stage_" + (i % 50) }),
  legacy: (i) => call("ghost_proof_compare_functions", { project: id, address: at("ident"), other: id, otherAddress: at("lowonly"), leftCarriers: ["x0"], rightCarriers: ["x0"] }),
  mixed: (i) => [requests.proof, requests.analyze, requests.search][i % 3](i),
};
const samples = [[0, rss()]];
let failed = 0;
const t0 = performance.now();
for (let i = 0; i < count; i += 8) {
  await Promise.all(Array.from({ length: Math.min(8, count - i) }, (_, k) => requests[kind](i + k).catch(() => failed++)));
  if (i % 200 === 0) samples.push([i + 8, rss()]);
}
samples.push([count, rss()]);
const seconds = (performance.now() - t0) / 1000;
await new Promise((r) => setTimeout(r, 2000));
const idle = rss();
await client.close();
const half = samples.filter(([n]) => n >= count / 2);
const slope = half.length > 1 ? Math.round(((half.at(-1)[1] - half[0][1]) / (half.at(-1)[0] - half[0][0])) * 1000 * 10) / 10 : null;
const result = { kind, count, failed, seconds: Math.round(seconds * 10) / 10, startMiB: samples[0][1], peakMiB: Math.max(...samples.map((s) => s[1])),
  idleAfterMiB: idle, secondHalfSlopeMiBPer1000: slope, samples };
if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, JSON.stringify(result, null, 1)); }
console.log(JSON.stringify({ ...result, samples: undefined }));
