import { exerciseV8 } from "./v8-protocol.mjs";
import { exerciseV67 } from "./v67-protocol.mjs";
import { exerciseV45 } from "./v45-protocol.mjs";
import { exerciseV3 } from "./v3-protocol.mjs";
import assert from "node:assert/strict";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
const env = {
  ...process.env,
  GHOST_STORE: mkdtempSync(join(tmpdir(), "ghost-protocol-")),
  GHOST_TOKEN: randomBytes(32).toString("hex"),
  GHOST_PORT: "49581",
};
const run = (...args) =>
  execFileSync(resolve("dist/ghost-project"), args, {
    env,
    encoding: "utf8",
  }).trim();
const fixture = "fixtures/branches-arm64";
const bytes = readFileSync(fixture);
const id = run("approve", fixture),
  other = run("approve", "fixtures/branches-x64");
async function exercise(client) {
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name: "ghost_" + name, arguments: args });
    assert(!r.isError, JSON.stringify(r));
    return r.structuredContent.data;
  };
  const tools = (await client.listTools()).tools;
  // 9.2 Full profile: the exact 9.1 read catalog plus the eight compound tools.
  const catalog = JSON.parse(readFileSync("tests/efficiency/tool-catalog.json", "utf8"));
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [...catalog.read, ...catalog.compound].sort());
  assert.equal(tools.length, 96);
  assert(
    tools.every(
      (t) => t.annotations.readOnlyHint && t.inputSchema.type === "object",
    ),
  );
  writeFileSync("dist/tool-schemas.json", JSON.stringify(tools, null, 2));
  assert.equal((await call("list_projects")).total, 2);
  assert.equal(
    (await call("open_project", { project: id })).info.architecture,
    "arm64",
  );
  const functions = (await call("list_functions", { project: id })).items;
  const fn = functions.find((f) => f.name === "_tally");
  assert(fn);
  const args = { project: id, address: fn.address };
  const [dis, cfg, strings] = await Promise.all([
    call("disassemble", { ...args, end: fn.end }),
    call("get_cfg", args),
    call("list_strings", { project: id }),
  ]);
  assert(cfg.edges.some((e) => e.kind === "branch"));
  assert(dis.items.some((i) => i.flow === "conditional"));
  assert(strings.items.some((s) => s.text === "GHOST compiler fixture"));
  assert(
    (
      await call("disassemble", {
        ...args,
        traversal: "recursive",
        end: fn.end,
      })
    ).items.length > 0,
  );
  const probes = [
    ...[
      "get_ir",
      "get_ssa",
      "get_dominators",
      "get_loop_analysis",
      "get_decompilation_diagnostics",
      "get_dataflow",
      "get_function_signature",
      "get_inferred_types",
      "get_analysis_confidence",
      "get_analysis_provenance",
      "get_function_fingerprint",
      "get_source_mapping",
    ].map((n) => [n, args]),
    ["get_variable_references", { ...args, variable: "w0" }],
    ["get_debug_info", { project: id }],
    ["list_structures", { project: id }],
    ["search_functions", { project: id, query: "tally" }],
    ["match_functions", { ...args, other: id }],
    ["get_function_diff", { ...args, other: id, otherAddress: fn.address }],
    ["get_status", {}],
    ["get_native_metadata", { project: id, view: "linkedit" }],
    ["get_binary_info", { project: id }],
    ["list_architectures", { project: id }],
    ["list_sections", { project: id }],
    ["get_function", args],
    ["get_instruction", args],
    ["get_call_graph", { project: id }],
    ["get_xrefs", args],
    ["search_strings", { project: id, query: "fixture" }],
    ["list_imports", { project: id }],
    ["list_exports", { project: id }],
    ["list_symbols", { project: id }],
    ["resolve_address", args],
    ["search_instructions", { ...args, end: fn.end, query: "ret" }],
    ["get_analysis_summary", { project: id }],
    ["export_report", { project: id }],
  ];
  for (const [name, arguments_] of probes) assert(await call(name, arguments_));
  const pageOne = await call("get_ir", { ...args, limit: 1 });
  assert.equal(pageOne.items.length, 1);
  assert.equal(pageOne.next, 1);
  assert.equal((await call("get_dominators", args)).total, cfg.nodes.length);
  assert(
    (await call("get_loop_analysis", args)).items.some((loop) =>
      loop.members.includes(loop.header),
    ),
  );
  assert.equal(
    (
      await call("get_function_diff", {
        ...args,
        other: id,
        otherAddress: fn.address,
      })
    ).total,
    0,
  );
  assert(
    (
      await call("search_functions", { project: id, query: "TALLY" })
    ).items.some((x) => x.address === fn.address),
  );
  assert(
    (
      await client.callTool({
        name: "ghost_match_functions",
        arguments: { ...args, other: "0".repeat(64) },
      })
    ).isError,
  );
  const i = dis.items[0];
  assert.equal(
    (await call("read_bytes", { ...args, length: i.size })).bytes,
    i.bytes,
  );
  assert.equal(
    (await call("compare_binaries", { project: id, other })).after.info
      .architecture,
    "x86_64",
  );
  const answer = functions.find((f) => f.name === "_answer");
  assert(
    (
      await call("decompile", { project: id, address: answer.address })
    ).items.some((i) => i.text.includes("return 42")),
  );
  assert(
    (
      await client.callTool({
        name: "ghost_open_project",
        arguments: { project: "0".repeat(64) },
      })
    ).isError,
  );
  assert(
    (
      await client.callTool({
        name: "ghost_read_bytes",
        arguments: { ...args, length: 4097 },
      })
    ).isError,
  );
  assert(
    (await client.readResource({ uri: "ghost://project/" + id + "/metadata" }))
      .contents.length,
  );
  // Create a local source-owned dSYM and verify the positive cases over the wire.
  const obj = join(env.GHOST_STORE, "compiler.o"),
    binary = join(env.GHOST_STORE, "compiler");
  execFileSync("clang++", [
    "-arch",
    "arm64",
    "-O1",
    "-g",
    "-c",
    "fixtures/compiler.cpp",
    "-o",
    obj,
  ]);
  execFileSync("clang++", ["-arch", "arm64", obj, "-o", binary]);
  execFileSync("dsymutil", [binary, "-o", binary + ".dSYM"]);
  const debug = run("approve", binary);
  run("attach-debug", debug, binary + ".dSYM");
  const spills = (
    await call("search_functions", { project: debug, query: "_spills" })
  ).items[0];
  const key = { project: debug, address: spills.address };
  assert(
    (await call("get_source_mapping", key)).items.some(
      (x) => x.file === "compiler.cpp" && x.line > 0,
    ),
  );
  const indirect = (
    await call("search_functions", { project: debug, query: "_indirect" })
  ).items[0];
  assert(
    (
      await call("get_indirect_branches", {
        project: debug,
        address: indirect.address,
      })
    ).items.some((x) => x.mnemonic === "br"),
  );
  const signature = await call("get_function_signature", key);
  assert.equal(signature.debugDeclaration.name, "spills");
  assert.equal(signature.debugParameters.total, 2);
  const structures = (await call("list_structures", { project: debug })).items;
  const pair = structures.find((x) => x.name === "Pair");
  assert(pair);
  assert.deepEqual(
    (
      await call("list_structures", { project: debug, structureId: pair.id })
    ).items.map((x) => x.byteOffset),
    [0, 4],
  );
  assert(
    (await call("get_inferred_types", key)).items.some(
      (x) => x.storage === "stack",
    ),
  );
  const components = await call("get_loop_analysis", {
    ...args,
    view: "components",
  });
  assert(components.items.some((x) => x.cyclic));
  const left = run("approve", "fixtures/joins-arm64.o"),
    edited = join(env.GHOST_STORE, "edition.S"),
    image = join(env.GHOST_STORE, "edition.o");
  const source = readFileSync("fixtures/joins.S", "utf8");
  writeFileSync(
    edited,
    source
      .replace("    mov w2, #19", "    nop\n    mov w2, #19")
      .replace("mov w0, #3", "mov w0, #4"),
  );
  execFileSync("clang", ["-arch", "arm64", "-c", edited, "-o", image]);
  const right = run("approve", image);
  for (const [name, expected] of [
    ["_choose", "equal scalar projection"],
    ["_countsum", "equal bytes"],
    ["_classify", "equal symbol name"],
  ]) {
    const old = (await call("search_functions", { project: left, query: name }))
      .items[0];
    const match = (
      await call("match_functions", {
        project: left,
        address: old.address,
        other: right,
      })
    ).items[0];
    assert.equal(match.criterion, expected);
    const delta = await call("get_function_diff", {
      project: left,
      address: old.address,
      other: right,
      otherAddress: match.address,
      view: "pseudocode",
    });
    assert.equal(delta.total > 0, name === "_classify");
  }
  console.log(
    "Passed UUID-matched debug metadata, SCCs and three controlled cross-version function comparisons",
  );
  console.log(
    "Passed discovery, schemas, project isolation, function, bytes, CFG, lift, comparison, resource and concurrency checks",
  );
}
let child;
const http = process.argv.includes("--http");
const client = new Client({ name: "ghost-verification", version: "1" });
try {
  let transport;
  if (http) {
    child = spawn(resolve("dist/GhostMCP"), ["--http"], {
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const url = new URL("http://127.0.0.1:" + env.GHOST_PORT + "/mcp");
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(url);
        assert.equal(r.status, 401);
        break;
      } catch (e) {
        if (child.exitCode !== null || i === 59) throw e;
        await sleep(100);
      }
    }
    const oversize = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.GHOST_TOKEN,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ payload: " ".repeat(65536) }),
    });
    assert.equal(oversize.status, 413);
    transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: "Bearer " + env.GHOST_TOKEN } },
    });
  } else
    transport = new StdioClientTransport({
      command: resolve("dist/GhostMCP"),
      args: [],
      env,
    });
  await client.connect(transport);
  await exercise(client);
  await exerciseV3(client, run, env.GHOST_STORE);
  await exerciseV45(client, run, env.GHOST_STORE);
  await exerciseV67(client, run);
  await exerciseV8(client, run);
  run("revoke", id);
  assert(
    (
      await client.callTool({
        name: "ghost_get_binary_info",
        arguments: { project: id },
      })
    ).isError,
  );
  assert.deepEqual(bytes, readFileSync(fixture));
  console.log("Passed live revocation and original byte integrity");
} finally {
  await client.close();
  child?.kill();
}
