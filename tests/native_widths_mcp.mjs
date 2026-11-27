import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const store = mkdtempSync(join(tmpdir(), "ghost-native-widths-"));
const env = { ...process.env, GHOST_STORE: store, GHOST_WRITES: "0" };
const client = new Client({ name: "ghost-native-widths-test", version: "1" });
const transport = new StdioClientTransport({
  command: resolve("dist/GhostMCP"),
  args: [],
  env,
});
const manage = (...args) =>
  execFileSync(resolve("dist/ghost-project"), args, {
    env,
    encoding: "utf8",
  }).trim();
const call = (name, args) => client.callTool({ name, arguments: args });
const verified = async (...args) => {
  const result = await call(...args);
  assert(!result.isError, JSON.stringify(result));
  return result.structuredContent.data;
};

try {
  const fixture = join(store, "widths.o");
  execFileSync("clang", [
    "-arch",
    "arm64",
    "-c",
    "fixtures/native_widths.S",
    "-o",
    fixture,
  ]);
  const project = manage("save", fixture);
  await client.connect(transport);
  assert((await call("ghost_get_ssa", { project, address: "0x0" })).isError);
  manage("grant", project);
  const functions = await verified("ghost_search_functions", {
    project,
    query: "_wide_constant",
  });
  const address = functions.items[0].address;
  const query = { project, address };
  const ssa = await verified("ghost_get_ssa", query);
  assert.equal(ssa.valueBits, 64);
  assert(
    ssa.items.some(
      (definition) => definition.constant === "0xfedc89ab00000def",
    ),
  );
  assert(ssa.items.every((definition) => definition.width === 64));
  const signature = await verified("ghost_get_function_signature", query);
  assert.equal(signature.returnProjection, "64 bits");
  const types = await verified("ghost_get_inferred_types", query);
  assert(types.items.some((type) => type.name === "x0" && type.bits === 64));
  const pseudo = await verified("ghost_decompile", query);
  assert(pseudo.items.some((statement) => statement.ir === "return.u64"));
  manage("revoke", project);
  assert((await call("ghost_get_ssa", query)).isError);
  console.log(
    "PASS authorized 64-bit SSA, constants, signatures, types and decompile over MCP",
  );

  const image = join(store, "metadata");
  execFileSync("clang", [
    "-arch",
    "arm64",
    "-fobjc-arc",
    "-Wl,-fixup_chains",
    "fixtures/native_metadata.m",
    "-lobjc",
    "-o",
    image,
  ]);
  const metadataProject = manage("approve", image);
  const metadataQuery = { project: metadataProject };
  const selectors = await verified("ghost_get_native_metadata", {
    ...metadataQuery,
    view: "selectors",
  });
  assert(selectors.items.some((row) => row.name === "sum:with:"));
  const commands = await verified("ghost_get_native_metadata", {
    ...metadataQuery,
    view: "linkedit",
    limit: 1,
  });
  assert.equal(commands.items.length, 1);
  assert(commands.total > 1 && commands.next === 1);
  manage("revoke", metadataProject);
  assert((await call("ghost_get_native_metadata", metadataQuery)).isError);
  console.log(
    "PASS native metadata schema, pagination, selector evidence and live revocation over MCP",
  );
} finally {
  await client.close();
  rmSync(store, { recursive: true, force: true });
}
