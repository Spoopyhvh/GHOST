import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { readFileSync } from "node:fs";
const fx = JSON.parse(readFileSync(process.argv[2]));
const env = { ...process.env, GHOST_STORE: fx.store };
for (const profile of ["compact", "standard", "full"]) {
  const c = new Client({ name: "smoke", version: "1" });
  await c.connect(new StdioClientTransport({ command: "dist/GhostMCP", args: ["--profile", profile], env, stderr: "inherit" }));
  const { tools } = await c.listTools();
  console.log(profile, tools.length, JSON.stringify(tools).length);
  if (profile === "compact") {
    const P = fx.ids.native;
    const calls = [
      ["ghost_overview", {}], ["ghost_overview", { project: P }], ["ghost_overview", { project: fx.ids.lua }],
      ["ghost_analyze", { project: P, targets: ["classify", "0x88"] }],
      ["ghost_analyze", { project: fx.ids.lua, targets: ["clamp", "f2"] }],
      ["ghost_search", { query: "mix" }], ["ghost_search", { query: "SYNTHETIC" }],
      ["ghost_trace", { project: fx.ids.large, target: "main", scope: "calls", depth: 2 }],
      ["ghost_trace", { project: P, target: "0x88", scope: "data", direction: "backward", variable: "x0" }],
      ["ghost_trace", { project: P, target: "classify", scope: "data", variable: "w0" }],
      ["ghost_compare", { project: P, other: fx.ids.nativeV2 }],
      ["ghost_compare", { project: P, address: "triple_shift", otherAddress: "triple_mul" }],
      ["ghost_compare", { project: P, address: "triple_shift", otherAddress: "triple_mul", formal: true }],
      ["ghost_compare", { project: P, address: "ident", otherAddress: "low_only", formal: true }],
      ["ghost_evidence", { project: P, refs: ["ins:0x10-0x20", "bytes:0x10-0x18", "ssa:0x88", "ev:" + fx.evidence.shared, "ev:" + fx.evidence.private, "cfg:0x10"] }],
      ["ghost_resume", { project: P }], ["ghost_resume", { project: P, investigation: fx.investigation.id, checkpoint: fx.investigation.checkpoint }],
      ["ghost_resume", { project: P, investigation: fx.investigation.private }],
      ["ghost_batch", { project: P, ops: [{ tool: "analyze", args: { targets: ["helper"] } }, { tool: "analyze", args: { targets: ["helper"] } }, { tool: "search", args: { query: "triple" } }, { tool: "evidence", args: { refs: ["pseudo:0x88"] } }] }],
    ];
    for (const [name, args] of calls) {
      const t = performance.now();
      const r = await c.callTool({ name, arguments: args });
      const text = r.content?.[0]?.text ?? "";
      console.log("\n##", name, JSON.stringify(args).slice(0, 90), r.isError ? "ERROR" : "", text.length, "bytes", Math.round(performance.now() - t), "ms", r.structuredContent && !r.isError ? "HAS-STRUCTURED" : "");
      console.log(text.slice(0, process.env.FULL ? 100000 : 700));
    }
  }
  await c.close();
}
