import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

export async function exerciseV3(client, admin, store) {
  async function request(name, args, allowed = true) {
    const result = await client.callTool({
      name: "ghost_" + name,
      arguments: args,
    });
    assert.equal(Boolean(result.isError), !allowed, JSON.stringify(result));
    return result.structuredContent?.data;
  }
  const file = "fixtures/lua-source.lua";
  const bytes = readFileSync(file);
  const id = admin("save", file, "lua");
  const project = { project: id };
  await request("lua_get_info", project, false);
  admin("grant", id);
  const info = await request("lua_get_info", project);
  assert.equal(info.kind, "source");
  assert.equal(info.info.status, "parsed");
  const fn = await request("lua_list_functions", { ...project, limit: 1 });
  assert.equal(fn.next, 1);
  const root = { ...project, functionId: fn.items[0].id };
  assert.equal(
    (await request("lua_get_function", root)).function.id,
    fn.items[0].id,
  );
  assert((await request("lua_get_ast", { ...project, limit: 1 })).next);
  assert((await request("lua_get_cfg", root)).edges.length);
  assert((await request("lua_get_constants", root)).items.length);
  assert((await request("lua_get_call_graph", project)).items.length);
  assert((await request("lua_get_xrefs", project)).items.length);
  assert(
    (await request("lua_get_simplified_source", project)).items.some((line) =>
      line.text.includes('"Ghost"'),
    ),
  );
  assert(
    (await request("lua_get_transformation_log", project)).items.some(
      (row) => row.justification && row.start < row.end,
    ),
  );

  const binary = admin(
    "approve",
    "fixtures/lua-bytecode/lua-5.4.8.luac",
    "lua",
  );
  const types = await request("lua_list_functions", { project: binary });
  const closure = types.items.find((p) => p.parent !== null);
  const selected = { project: binary, functionId: closure.id };
  assert((await request("lua_disassemble", selected)).items[0].raw);
  assert((await request("lua_decompile", selected)).items[0].text);
  assert((await request("lua_get_upvalues", selected)).items.length);

  assert.equal((await request("get_privacy_status", {})).telemetry, false);
  assert.equal((await request("get_extension_info", {})).apiVersion, 1);
  const digest = createHash("sha256").update(bytes).digest("hex");
  assert.deepEqual(await request("verify_project_integrity", project), {
    sha256: digest,
    recorded: digest,
    bytes: bytes.length,
    status: "verified",
  });
  assert.equal(
    JSON.parse(admin("report-extension", id, "sdk/examples/functions.json"))
      .rows[0].id,
    "f0",
  );

  admin("offline");
  await request("lua_get_info", project, false);
  await assert.rejects(
    client.readResource({ uri: "ghost://project/" + id + "/metadata" }),
  );
  admin("online");
  assert.equal((await request("lua_get_info", project)).kind, "source");
  const related = admin("approve", "fixtures/lua-bytecode/closures.lua", "lua");
  assert(
    (await request("lua_correlate_source", { project: related, other: binary }))
      .items.length,
  );
  admin("revoke", binary);
  await request(
    "lua_correlate_source",
    { project: related, other: binary },
    false,
  );
  await request("lua_disassemble", selected, false);
  const log = JSON.parse(admin("audit"));
  assert(
    log.some(
      (x) =>
        x.tool === "lua_get_info" && x.outcome === "ok" && x.project === id,
    ),
  );
  assert(
    log.some((x) => x.tool === "lua_disassemble" && x.outcome === "rejected"),
  );
  assert(log.every((x) => !Object.hasOwn(x, "arguments")));
  const db = new DatabaseSync(resolve(store, "projects.sqlite3"));
  db.prepare("UPDATE projects SET source=? WHERE id=?").run(
    Buffer.from("changed"),
    id,
  );
  db.close();
  assert.equal(
    (await request("verify_project_integrity", project)).status,
    "mismatch",
  );
  assert.deepEqual(readFileSync(file), bytes);
  console.log(
    "Passed all Lua tools, paginated actual data, local extension, live offline gate, audit and digest mismatch",
  );
}
