// Exercise the existing read-only Lua interfaces with one approved compiler fixture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const resources = resolve(process.env.GHOST_TEST_RESOURCES || "dist");
const store = mkdtempSync(join(tmpdir(), "ghost-lua-lexical-mcp-"));
const env = { ...process.env, GHOST_STORE: store };
const projectAdmin = (...args) =>
  execFileSync(join(resources, "ghost-project"), args, {
    env,
    encoding: "utf8",
    timeout: 10000,
  }).trim();
const client = new Client({
  name: "ghost-lua-lexical-verification",
  version: "1",
});
try {
  const project = projectAdmin(
    "save",
    "fixtures/lua-bytecode/lua-5.4.8.luac",
    "lua",
  );
  await client.connect(
    new StdioClientTransport({ command: join(resources, "GhostMCP"), env }),
  );
  const request = (suffix, args = {}) =>
    client.callTool({
      name: "ghost_lua_" + suffix,
      arguments: { project, ...args },
    });
  assert.equal((await request("list_functions")).isError, true);
  projectAdmin("grant", project);
  async function read(suffix, args) {
    const response = await request(suffix, args);
    assert(!response.isError, JSON.stringify(response));
    return response.structuredContent.data;
  }
  const functions = (await read("list_functions")).items;
  const sum = functions.find(
    (fn) => fn.signature?.parameters[0]?.name === "limit",
  );
  assert.equal(sum.signature.parameters[0].nameOrigin, "debug-local");
  const { items: nodes } = await read("get_cfg", { functionId: sum.id });
  const { numericLoop } = nodes.find((node) => node.numericLoop);
  const { items: instructions } = await read("disassemble", {
    functionId: sum.id,
    offset: numericLoop.initPc,
    limit: 1,
  });
  assert.deepEqual(instructions[0].numericLoop, numericLoop);
  assert.equal(instructions[0].opcode, "FORPREP");
  const make = functions.find(
    (fn) => fn.signature.parameters[0]?.name === "start",
  );
  assert(
    (await read("decompile", { functionId: make.id })).items.some((line) =>
      line.text.includes("close frame upvalues on exit"),
    ),
  );
  projectAdmin("revoke", project);
  assert.equal(
    (await request("get_cfg", { functionId: sum.id })).isError,
    true,
  );
  console.log(
    JSON.stringify({
      transport: "stdio",
      delivered: [
        "lua_list_functions",
        "lua_get_cfg",
        "lua_disassemble",
        "lua_decompile",
      ],
      privateDenied: true,
      revokedDenied: true,
    }),
  );
} finally {
  await client.close();
  rmSync(store, { recursive: true, force: true });
}
