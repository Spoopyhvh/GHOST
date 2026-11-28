// GHOST 9.2: the Efficiency workspace controls are functional.
// Each control runs a ghost-project command; this test proves every command
// takes effect where it should.
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { buildFixture, root } from "./fixture.mjs";

const fx = buildFixture({ prefix: "ghost-effsettings-" });
const stats = () => JSON.parse(fx.admin("efficiency-stats"));
async function tools(args = []) {
  const c = new Client({ name: "ghost-settings", version: "1" });
  await c.connect(new StdioClientTransport({ command: join(root, "GhostMCP"), args, env: fx.env, stderr: "ignore" }));
  const { tools } = await c.listTools();
  return { c, names: tools.map((t) => t.name) };
}

// Profile: stored default is honored by new servers; an explicit flag wins.
assert.equal(stats().settings.profile, "full");
fx.admin("efficiency-set", "mcp-profile", "compact");
let s = await tools();
assert.equal(s.names.length, 8);
await s.c.close();
fx.admin("efficiency-set", "mcp-profile", "standard");
s = await tools();
assert(s.names.length > 8 && s.names.length < 96, String(s.names.length));
await s.c.close();
s = await tools(["--profile", "full"]);
assert.equal(s.names.length, 96);
const status = JSON.parse((await s.c.callTool({ name: "ghost_get_status", arguments: {} })).content[0].text);
assert.equal(status.data.profile, "full");
assert.equal(status.data.server, "10.0.0-dev.1");
await s.c.close();
assert.throws(() => fx.admin("efficiency-set", "mcp-profile", "everything"));

// Detail: compound responses use the stored default when none is requested.
fx.admin("efficiency-set", "mcp-profile", "compact");
fx.admin("efficiency-set", "response-detail", "standard");
s = await tools();
let r = JSON.parse((await s.c.callTool({ name: "ghost_analyze", arguments: { project: fx.ids.native, targets: ["classify"] } })).content[0].text);
assert.equal(r.detail, "standard");
r = JSON.parse((await s.c.callTool({ name: "ghost_analyze", arguments: { project: fx.ids.native, targets: ["classify"], detail: "brief" } })).content[0].text);
assert.equal(r.detail, "brief");

// Cache: disable stops lookups; enable resumes; clear empties; limit is stored.
fx.admin("efficiency-set", "cache-enabled", "off");
fx.admin("cache-clear");
await s.c.callTool({ name: "ghost_overview", arguments: { project: fx.ids.large } });
assert.equal(JSON.parse(fx.admin("cache-stats")).entries, 0);
fx.admin("efficiency-set", "cache-enabled", "on");
await s.c.callTool({ name: "ghost_overview", arguments: { project: fx.ids.large } });
assert(JSON.parse(fx.admin("cache-stats")).entries > 0);
assert.equal(JSON.parse(fx.admin("cache-clear")).removed > 0, true);
assert.equal(JSON.parse(fx.admin("cache-stats")).entries, 0);
fx.admin("efficiency-set", "cache-limit-mib", "64");
assert.equal(stats().settings.cacheLimitMiB, 64);
assert.throws(() => fx.admin("efficiency-set", "cache-limit-mib", "1"));

// Statistics: session and cumulative views see requests; connected client listed; reset clears.
const report = stats();
assert(report.session.requests >= 4 && report.session.compound >= 4, JSON.stringify(report.session));
assert(report.clients.some((c) => c.client === "ghost-settings" && c.profile === "compact"));
assert(report.cumulative.requests >= report.session.requests);
assert(report.byTool.some((t) => t.tool === "analyze" && t.kind === "compound"));
assert.match(report.modelTokens, /Not visible/);
await s.c.close();
fx.admin("efficiency-reset");
assert.equal(stats().cumulative.requests, 0);
console.log("PASS efficiency settings: profile, detail, cache enable/limit/clear and statistics reset take effect");
