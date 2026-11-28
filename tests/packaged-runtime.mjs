import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const inputApp = resolve(process.argv.slice(2).find((argument) => argument !== "--desktop") ?? "dist/GHOST.app");
const root = realpathSync(mkdtempSync(join(tmpdir(), "ghost-package-")));
const realParent = join(root, "Aplicações de verificação");
const aliasParent = join(root, "Applications alias");
const appName = "GHOST 検証 (portable).app";
const app = join(aliasParent, appName);
const resources = join(app, "Contents", "Resources");
const home = join(root, "Home");
const trapPath = join(root, "PATH without tools");
const preload = join(root, "preload.cjs");
const preloadMarker = join(root, "unexpected-preload");
const fallback = join(trapPath, "node");
const env = {
  HOME: home,
  TMPDIR: root,
  PATH: trapPath,
  GHOST_STORE: join(home, "Private registry"),
  GHOST_NODE: fallback,
  NODE_OPTIONS: `--require="${preload}"`,
  LANG: "C",
};
const client = new Client({ name: "ghost-portable-release-test", version: "1" });
const transport = new StdioClientTransport({
  command: join(resources, "GhostMCP"),
  cwd: home,
  env,
});
const run = (program, args, cwd = home) => execFileSync(program, args, {
  cwd,
  env,
  encoding: "utf8",
  timeout: 20_000,
}).trim();
const bundled = (program, ...args) => run(join(resources, program), args);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const call = async (name, args = {}, allowed = true) => {
  // callTool(params, options): the timeout was previously passed as an ignored third argument.
  const result = await client.callTool({ name, arguments: args }, { timeout: 10_000 });
  assert.equal(Boolean(result.isError), !allowed, JSON.stringify(result));
  return result.structuredContent?.data;
};

async function checkDesktopStartup() {
  const program = join(app, "Contents", "MacOS", "GHOST");
  const child = spawn(program, [], { cwd: home, env, stdio: "ignore" });
  const exited = once(child, "exit");
  try {
    const earlyExit = await Promise.race([exited, setTimeout(1800, null)]);
    assert.equal(earlyExit, null, "The clean-environment GHOST app exited at startup");
    console.log("PASS GHOST native application startup under a clean environment");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
}

try {
  for (const path of [realParent, home, trapPath]) mkdirSync(path);
  symlinkSync(realParent, aliasParent, "dir");
  writeFileSync(fallback, "#!/bin/sh\necho 'unexpected external Node' >&2\nexit 97\n", { mode: 0o755 });
  writeFileSync(preload, `require('node:fs').writeFileSync(${JSON.stringify(preloadMarker)}, 'loaded')\n`);
  run("/usr/bin/ditto", [inputApp, join(realParent, appName)]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  const plist = join(app, "Contents", "Info.plist");
  run("/usr/bin/plutil", ["-lint", plist]);
  const target = run("/usr/bin/plutil", ["-extract", "LSMinimumSystemVersion", "raw", "-o", "-", plist]);
  const cliBuild = run("/usr/bin/otool", ["-l", join(resources, "GhostCLI")]);
  const cliTarget = cliBuild.match(/cmd LC_BUILD_VERSION[\s\S]*?\bminos\s+(\S+)/)?.[1];
  assert.equal(cliTarget, target, "GhostCLI deployment target must match GHOST.app");

  const pin = JSON.parse(readFileSync(join(resources, "node-runtime.lock.json")));
  const sourcePin = JSON.parse(readFileSync(new URL("../scripts/node-runtime.lock.json", import.meta.url)));
  const notice = readFileSync(join(resources, "licenses", "Node.js.txt"));
  const sbom = JSON.parse(readFileSync(join(resources, "GHOST-SBOM.cdx.json")));
  assert.deepEqual(pin, sourcePin);
  assert.equal(digest(notice), pin.licenseSha256);
  assert(sbom.components.some(({ name, version }) => name === "Node.js" && version === pin.version));
  const identity = JSON.parse(bundled("ghost-node", "-p", "JSON.stringify([process.version, process.arch, process.execPath])"));
  const helper = join(realParent, appName, "Contents", "Helpers", "node");
  assert.deepEqual(identity, ["v" + pin.version, "arm64", helper]);
  const systemDeps = run("/usr/bin/otool", ["-L", helper]).split("\n").slice(1);
  assert(systemDeps.length && systemDeps.every((dep) => /^\s*(?:\/System\/Library\/|\/usr\/lib\/)/.test(dep)));
  console.log(`PASS relocated signed bundle, macOS ${target} CLI target, pinned Node and license with no external Node on PATH`);

  const native = resolve("fixtures/branches-arm64");
  const lua = resolve("fixtures/lua-bytecode/lua-5.4.8.luac");
  assert.equal(JSON.parse(bundled("GhostCLI", native)).info.architecture, "arm64");
  assert.equal(JSON.parse(bundled("GhostCLI", lua, "lua")).lua.info.version, "5.4");
  const specificationPath = join(resources, "memory-disjoint.json");
  const proof = JSON.parse(bundled("GhostProof", "compare-memory", specificationPath));
  assert.equal(proof.status, "proven-equivalent");
  const project = bundled("ghost-project", "save", native);
  const luaProject = bundled("ghost-project", "approve", lua, "lua");

  await client.connect(transport);
  const { tools } = await client.listTools();
  assert(tools.length >= 96 && tools.every(({ annotations }) => annotations.readOnlyHint));
  for (const name of ["ghost_get_cfg", "ghost_proof_compare_functions", "ghost_analyze", "ghost_batch"])
    assert(tools.some((t) => t.name === name), name);
  const memory = await call("ghost_proof_compare_memory_effects", {
    spec: JSON.parse(readFileSync(specificationPath, "utf8")),
  });
  assert.equal(memory.model, "ghost-finite-arrays/v1");
  assert.equal(memory.status, "proven-equivalent");
  assert.equal(memory.aliases[0].status, "disjoint");
  await call("ghost_open_project", { project }, false);
  bundled("ghost-project", "grant", project);
  const functions = await call("ghost_list_functions", { project });
  assert(functions.items.some(({ name }) => name === "_tally"));
  const answer = functions.items.find(({ name }) => name === "_answer");
  assert(answer, "The owned native fixture must contain _answer");
  const nativeProof = await call("ghost_proof_compare_functions", {
    project, address: answer.address, other: project, otherAddress: answer.address,
    leftCarriers: [], rightCarriers: [],
  });
  assert.equal(nativeProof.status, "proven-equivalent", JSON.stringify(nativeProof));
  assert.match(nativeProof.provenanceVerification, /Re-lifted approved source/);
  const luaInfo = await call("ghost_lua_get_info", { project: luaProject });
  assert.equal(luaInfo.info.version, "5.4");
  // 9.2 compound tools from the relocated bundle: compact text-only results,
  // formal comparison with re-lifting, Lua analysis, bundled skill.
  const compact = async (name, args) => {
    const r = await client.callTool({ name, arguments: args }, { timeout: 15_000 });
    assert(!r.isError, JSON.stringify(r));
    assert.equal(r.structuredContent, undefined);
    return JSON.parse(r.content[0].text);
  };
  const analysis = await compact("ghost_analyze", { project, targets: [answer.address] });
  assert.equal(analysis.functions[0].id, "fn:" + answer.address);
  const formal = await compact("ghost_compare", { project, address: answer.address, otherAddress: answer.address, formal: true });
  assert.equal(formal.formal.status, "proven-equivalent", JSON.stringify(formal));
  assert.match(formal.formal.provenance, /Re-lifted approved source/);
  assert.equal((await compact("ghost_analyze", { project: luaProject, targets: ["f0"] })).functions[0].id, "lua:f0");
  assert(existsSync(join(resources, "skills", "codex", "ghost-analysis", "SKILL.md")));
  console.log("PASS compound tools from the relocated bundle");
  bundled("ghost-project", "revoke", project);
  await call("ghost_open_project", { project }, false);
  assert(!existsSync(preloadMarker), "the packaged service loaded an inherited Node module");
  console.log("PASS portable native and Lua CLI, Z3 through CLI and MCP, and live project grant and revocation");

  if (process.argv.includes("--desktop")) await checkDesktopStartup();
} finally {
  await client.close();
  rmSync(root, { recursive: true, force: true });
}
