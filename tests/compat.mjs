import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
const store = mkdtempSync(join(tmpdir(), "ghost-v1-project-")),
  env = { ...process.env, GHOST_STORE: store };
const bytes = readFileSync("fixtures/branches-arm64"),
  report = JSON.parse(readFileSync("tests/data/legacy-arm64.json"));
const id = createHash("sha256").update("auto|0|").update(bytes).digest("hex"),
  fn = report.functions[0];
const db = new DatabaseSync(join(store, "projects.sqlite3"));
db.exec(
  "CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,info TEXT NOT NULL,report TEXT NOT NULL,source BLOB NOT NULL,approved INTEGER NOT NULL);CREATE TABLE notes(project TEXT,address TEXT,kind TEXT,text TEXT,PRIMARY KEY(project,address,kind));",
);
db.prepare("INSERT INTO projects VALUES(?,?,?,?,?,1)").run(
  id,
  "legacy",
  JSON.stringify(report.info),
  JSON.stringify(report),
  bytes,
);
db.prepare("INSERT INTO notes VALUES(?,?,?,?)").run(
  id,
  fn.address,
  "comment",
  "original",
);
const admin = (...args) =>
  execFileSync(resolve("dist/ghost-project"), args, {
    env,
    encoding: "utf8",
  }).trim();
const c = new Client({ name: "old-snapshot", version: "1" });
try {
  await c.connect(
    new StdioClientTransport({
      command: resolve("dist/GhostMCP"),
      args: [],
      env,
    }),
  );
  const args = { project: id, address: fn.address };
  const call = async (name) =>
    (await c.callTool({ name: "ghost_" + name, arguments: args }))
      .structuredContent.data;
  assert((await c.callTool({ name: "ghost_get_ir", arguments: args })).isError);
  assert(JSON.parse(admin("grant-review")).items.some((row) => row.id === id && !row.approved));
  admin("grant-review-decide", id, "unreviewed", "keep");
  assert.equal((await call("get_ir")).status, "legacy");
  assert.deepEqual((await call("decompile")).items, fn.pseudocode.slice(0, 64));
  assert.equal(admin("save", "fixtures/branches-arm64"), id);
  assert.equal((await call("get_ir")).status, "partial");
  assert.equal((await call("get_function")).annotations[0].text, "original");
  admin("note", id, fn.address, "comment", "v2");
  admin("undo", id);
  assert.equal((await call("get_function")).annotations[0].text, "original");
  admin("redo", id);
  assert.equal((await call("get_function")).annotations[0].text, "v2");
  admin("undo", id);
  admin("note", id, fn.address, "comment", "new");
  assert.throws(() => admin("redo", id));
  const budgeted = admin("save", "fixtures/branches-arm64", "auto", "0", "4");
  assert.notEqual(budgeted, id);
  assert.equal(JSON.parse(admin("inspect", budgeted)).instructions.length, 4);
  assert.equal(JSON.parse(admin("list")).length, 1);
  assert.equal(
    JSON.parse(admin("diff", id, fn.address, id, fn.address, "0")).total,
    0,
  );
  admin("revoke", id);
  assert((await c.callTool({ name: "ghost_get_ir", arguments: args })).isError);
  console.log(
    "Passed live schema-1 reads, in-place upgrade, annotation history, budget-specific private snapshots and local diff",
  );
} finally {
  await c.close();
  db.close();
}
