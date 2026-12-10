import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { assemble, wrapped, helperWrite } from "./virtual-fixtures.mjs";

const store = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-virtual-"));
const env = { ...process.env, GHOST_STORE: store };
const client = new Client({ name: "virtual-lua-regression", version: "1" });
try {
  let project = execFileSync(
    process.execPath,
    [
      "server/admin.mjs",
      "approve",
      "fixtures/lua-virtual/resolver_v2.lua",
      "lua",
    ],
    { env, encoding: "utf8" },
  ).trim();
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["server/ghost.mjs", "--profile", "compact"],
      env,
    }),
  );
  async function call(name, args) {
    const result = await client.callTool({
      name: "ghost_" + name,
      arguments: { project, ...args },
    });
    assert(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  const overview = await call("overview", {});
  assert.equal(overview.info.virtualRecovery.instructionRecords, 1132);
  const trace = await call("trace", {
    scope: "variable",
    target: "m_flGoalFeetYaw",
  });
  assert.equal(trace.total, 1);
  const writer = trace.rows[0];
  assert.equal(writer.pc, 112);
  assert.match(JSON.stringify(writer.registrations), /e_callbacks.HITSCAN/);
  assert.equal(
    (await call("trace", { scope: "variable", target: "m_bForceWeaponUpdate" }))
      .total,
    0,
  );
  assert.match(
    JSON.stringify(await call("analyze", { targets: [writer.function] })),
    /virtual-prototype/,
  );
  const source = await call("evidence", {
    refs: [writer.ref],
    offset: 108,
    limit: 8,
  });
  assert.match(JSON.stringify(source), /m_flGoalFeetYaw/);
  const fixture = path.join(store, "helpers.lua");
  fs.writeFileSync(fixture, wrapped(assemble(helperWrite)));
  project = execFileSync(
    process.execPath,
    ["server/admin.mjs", "approve", fixture, "lua"],
    { env, encoding: "utf8" },
  ).trim();
  const helpers = await call("trace", {
    scope: "variable",
    target: "observed",
  });
  assert.equal(helpers.total, 2);
  assert.equal(helpers.truncated, false);
  const linked = helpers.rows.find((row) => row.registrations.length);
  const [registration] = linked.registrations;
  assert.equal(registration.pc, 9);
  assert.equal(registration.event, "e_callbacks.TEST");
  assert.deepEqual(registration.calls, [
    {
      from: registration.callback,
      to: linked.function,
      pc: 2,
      ref: "luasource:" + registration.callback,
    },
  ]);
  assert.equal(linked.pc, 3);
  assert.equal(
    helpers.rows.filter((row) => row.registrations.length === 0).length,
    1,
  );
  const shallow = await call("trace", {
    scope: "variable",
    target: "observed",
    depth: 0,
  });
  assert(shallow.truncated);
  assert(shallow.rows.every((row) => row.registrations.length === 0));
  console.log(
    "Compact overview, field trace, analysis and source evidence passed.",
  );
} finally {
  await client.close();
  fs.rmSync(store, { recursive: true, force: true });
}
