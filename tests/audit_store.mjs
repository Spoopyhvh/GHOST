// Runs against a built checkout. Every database, binary copy and child is test-owned.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const checkout = resolve(process.argv[2] || ".");
const root = mkdtempSync(join(tmpdir(), "ghost-db-audit-"));
const results = [];
const binary = join(root, "audited-fixture.o");
const original = readFileSync(join(checkout, "fixtures/joins-arm64.o"));
const id = createHash("sha256").update("auto|0|").update(original).digest("hex");
const sha = createHash("sha256").update(original).digest("hex");
const admin = join(checkout, "dist/ghost-project");
writeFileSync(binary, original);
async function check(name, run) {
  const folder = join(root, name);
  mkdirSync(folder);
  const env = { ...process.env, GHOST_STORE: folder };
  const registry = join(folder, "projects.sqlite3");
  const cmd = (...args) => execFileSync(admin, args, { env, encoding: "utf8", timeout: 15000 }).trim();
  try {
    await run({ env, registry, cmd });
    assert.deepEqual(readFileSync(binary), original);
    results.push({ test: name, pass: true });
  } catch (error) {
    results.push({ test: name, pass: false, diagnostic: error.message });
  }
}

try {
  await check("unknown-legacy-grants", ({ registry, cmd }) => {
    const db = new DatabaseSync(registry);
    const report = execFileSync(join(checkout, "dist/GhostCLI"), [binary], { encoding: "utf8" });
    db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,info TEXT,report TEXT,source BLOB)");
    db.prepare("INSERT INTO projects VALUES(?,?,?,?,?)").run(id, "legacy", JSON.stringify(JSON.parse(report).info), report, original);
    db.close();
    assert.deepEqual(JSON.parse(cmd("list")), [], "migration shared a project with no recorded grant");
    assert.equal(JSON.parse(cmd("library"))[0].id, id);
    assert.equal(cmd("grant", id), "1");
    assert.equal(JSON.parse(cmd("list"))[0].id, id);
  });

  await check("same-length-content-recovery", ({ registry, cmd, env }) => {
    assert.equal(cmd("save", binary), id);
    const location = JSON.parse(cmd("inspect", id)).instructions[0].address;
    cmd("note", id, location, "comment", "preserve this");
    const db = new DatabaseSync(registry);
    const broken = Buffer.from(original);
    broken[broken.length - 1] ^= 1;
    db.prepare("UPDATE projects SET source=? WHERE id=?").run(broken, id);
    const before = spawnSync(admin, ["verify", id], { env, encoding: "utf8" });
    assert.equal(before.status, 1);
    assert.equal(JSON.parse(before.stdout).status, "mismatch");
    try {
      assert.equal(cmd("save", binary), id);
      assert.deepEqual(Buffer.from(db.prepare("SELECT source FROM projects WHERE id=?").get(id).source), original, "reimport kept corrupt bytes");
      assert.equal(JSON.parse(cmd("verify", id)).sha256, sha);
      assert.equal(JSON.parse(cmd("inspect", id)).notes[0].text, "preserve this");
      assert.deepEqual(JSON.parse(cmd("list")), []);
    } finally { db.close(); }
  });

  await check("invalid-info-recovery", ({ registry, cmd }) => {
    assert.equal(cmd("approve", binary), id);
    const db = new DatabaseSync(registry);
    db.prepare("UPDATE projects SET info=? WHERE id=?").run("truncated", id);
    try {
      assert.equal(cmd("save", binary), id);
      assert.equal(JSON.parse(db.prepare("SELECT info FROM projects WHERE id=?").get(id).info).architecture, "arm64");
      assert.equal(JSON.parse(cmd("list"))[0].id, id);
    } finally { db.close(); }
  });

  await check("evidence-matches-snapshot-bytes", ({ registry, cmd, env }) => {
    const dbFile = cmd("save", binary);
    const db = new DatabaseSync(registry);
    try {
      const report = JSON.parse(cmd("inspect", dbFile));
      const first = report.instructions[0];
      const expected = original.subarray(Number(first.offset), Number(first.offset) + first.size).toString("hex");
      assert.equal(first.bytes, expected);
      first.bytes = "ff".repeat(first.size);
      assert.notEqual(first.bytes, expected);
      db.prepare("UPDATE projects SET report=? WHERE id=?").run(JSON.stringify(report), dbFile);
      const capture = spawnSync(admin, ["evidence-capture", dbFile, first.address, "check bytes", "tester"], {env,encoding:"utf8"});
      assert.equal(capture.status, 1, "accepted an observation whose machine bytes disagree with the stored file");
      assert.equal(db.prepare("SELECT count(*) AS n FROM evidence_records").get().n, 0);
    } finally { db.close(); }
  });

  await check("lua-evidence-within-source-span", ({ registry, cmd, env }) => {
    const lua = join(root, "span.lua");
    writeFileSync(lua, 'local label = "é"\nreturn label\n');
    const project = cmd("save", lua, "lua");
    const db = new DatabaseSync(registry);
    try {
      const report = JSON.parse(cmd("inspect", project));
      const node = report.lua.ast.at(-1);
      assert(node.end <= readFileSync(lua).length);
      const good = JSON.parse(cmd("evidence-capture", project, node.id, "", "tester"));
      assert.equal(good.observation.location.end, node.end);
      node.end = readFileSync(lua).length + 1;
      db.prepare("UPDATE projects SET report=? WHERE id=?").run(JSON.stringify(report), project);
      const capture = spawnSync(admin, ["evidence-capture", project, node.id, "", "tester"], { env,encoding:"utf8" });
      assert.equal(capture.status, 1, "accepted a source span beyond the original file");
      assert.equal(db.prepare("SELECT count(*) AS n FROM evidence_records").get().n, 1);
    } finally { db.close(); }
  });

  await check("authorization-at-audit-commit", async ({ registry, cmd }) => {
    assert.equal(cmd("approve", binary), id);
    const privacy = await import(pathToFileURL(join(checkout, "server/privacy.mjs")));
    const { revalidateEvidence } = await import(pathToFileURL(join(checkout, "server/revalidate-evidence.mjs")));
    const db = new DatabaseSync(registry);
    // Exercise the success-audit write used immediately before an MCP response.
    // Record a queued response even when pagination returned no item identifiers.
    const revision = () => db.prepare("SELECT value FROM settings WHERE key='visibility-revision'").get()?.value ?? 0;
    try {
      for (const action of ["revoke", "offline", "disable", "evidence-share", "investigation-share"]) {
        const anchor = JSON.parse(cmd("inspect", id)).instructions[0].address;
        let identifier;
        if (action === "evidence-share") identifier = JSON.parse(cmd("evidence-capture", id, anchor, "local", "test")).id;
        if (action === "investigation-share") identifier = JSON.parse(cmd("investigation-create", id, "local", "check", "test")).id;
        if (identifier) cmd(action, id, identifier, "on");
        const operation = action === "evidence-share" ? "list_evidence" :
          action === "investigation-share" ? "list_investigations" : "list_projects";
        const args = operation === "list_projects" ? {offset: 128} : {project: id, offset: 128};
        const stamp = revision();
        privacy.recordRequest(db, operation, args, "ok", stamp);
        if (action === "revoke") cmd(action, id);
        else if (identifier) cmd(action, id, identifier, "off");
        else cmd(action);
        // The old per-row checks have no items to recheck on an empty last page.
        revalidateEvidence(db, operation, args, {items: [], total: 1, next: null});
        const stale = () => privacy.recordRequest(db, operation, args, "ok", stamp);
        assert.throws(stale, /access|sharing|visibility/i, "stale aggregate survived " + action);
        if (action === "revoke") cmd("grant", id);
        else if (identifier) cmd(action, id, identifier, "on");
        else cmd(action === "offline" ? "online" : "enable");
        assert.throws(stale, /access|sharing|visibility/i, "old result survived a fresh grant");
        privacy.recordRequest(db, operation, args, "ok", revision());
        assert.equal(db.prepare("SELECT count(*) AS n FROM request_audit WHERE outcome='ok'").get().n, 2);
        db.exec("DELETE FROM request_audit");
      }
    } finally { db.close(); }
  });

  await check("mcp-annotation-audit-atomicity", async ({ cmd, env, registry }) => {
    cmd("approve", binary);
    const address = JSON.parse(cmd("inspect", id)).instructions[0].address;
    cmd("note", id, address, "comment", "original note");
    const db = new DatabaseSync(registry);
    // Simulate a failed audit INSERT in the disposable registry. A reported
    // rejection must leave both the original note and its history untouched.
    const client = new Client({ name: "audit-atomicity", version: "1" });
    try {
      await client.connect(new StdioClientTransport({
        command: join(checkout, "dist/GhostMCP"), env: { ...env, GHOST_WRITES: "1" },
      }));
      for (const failure of ["ABORT", "ROLLBACK"]) {
        db.exec("CREATE TRIGGER test_audit_failure BEFORE INSERT ON request_audit " +
          `WHEN NEW.outcome='ok' BEGIN SELECT RAISE(${failure},'audit unavailable'); END`);
        const reply = await client.callTool({
          name: "ghost_add_comment",
          arguments: { project: id, address, text: "temporary" },
        });
        assert.equal(reply.isError, true);
        assert.match(reply.structuredContent?.error ?? JSON.stringify(reply.content), /audit unavailable/);
        assert.equal(JSON.parse(cmd("inspect", id)).notes[0].text, "original note");
        assert.equal(db.prepare("SELECT count(*) AS n FROM note_history").get().n, 1);
        assert.equal(db.prepare("SELECT outcome FROM request_audit ORDER BY sequence DESC LIMIT 1").get().outcome, "rejected");
        db.exec("DROP TRIGGER test_audit_failure");
      }
    } finally { await client.close(); db.close(); }
  });

  await check("simultaneous-evidence-revisions", async ({ cmd, env, registry }) => {
    cmd("approve", binary);
    const address = JSON.parse(cmd("inspect", id)).instructions[0].address;
    const entry = JSON.parse(cmd("evidence-capture", id, address, "initial", "owner"));
    cmd("evidence-share", id, entry.id, "on");
    const writes = await Promise.allSettled(["reviewer-a", "reviewer-b"].map((name) =>
      promisify(execFile)(admin, ["evidence-revise", id, entry.id, "1", name, name], { env, timeout: 15000 })));
    assert.equal(writes.filter((row) => row.status === "fulfilled").length, 1);
    const rejected = writes.find((row) => row.status === "rejected");
    assert.match(rejected.reason.stderr, /revision conflict/);
    const revised = JSON.parse(cmd("evidence-get", id, entry.id));
    const history = JSON.parse(cmd("evidence-history", id, entry.id));
    assert.deepEqual(history.items.map((row) => row.revision), [2,1]);
    assert.equal(revised.shared, false);
    assert.equal(revised.note, revised.author);
    assert.equal(revised.sourceSha256, sha);
    const db = new DatabaseSync(registry);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
  });

  await check("interrupted-save", async ({ registry, cmd, env }) => {
    cmd("approve", binary);
    const addr = JSON.parse(cmd("inspect", id)).instructions[0].address;
    cmd("note", id, addr, "comment", "persistent");
    const db = new DatabaseSync(registry);
    db.prepare("UPDATE projects SET info=json_set(info,'$.engineRevision','previous') WHERE id=?").run(id);
    const query = "SELECT approved,info,report_revision,source_hash,report FROM projects WHERE id=?";
    const committed = db.prepare(query).get(id);
    db.close();
    // A connection-local trigger pauses the real UPSERT after its row change and before COMMIT.
    const script = [
      'import {writeSync} from "node:fs";',
      'const {db,approve}=await import(process.argv[1]);',
      'db.function("pause_save",()=>{ writeSync(1,"saving"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8000); return 0; });',
      'db.exec("CREATE TEMP TRIGGER pause AFTER UPDATE OF report ON projects BEGIN SELECT pause_save(); END");',
      'approve(process.argv[2],"auto","0",false);',
    ].join("\n");
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, pathToFileURL(join(checkout, "server/store.mjs")).href, binary],
      { env, stdio: ["ignore", "pipe", "inherit"] });
    const exited = once(child, "exit");
    try {
      const [marker] = await Promise.race([once(child.stdout, "data"), exited.then(() => { throw Error("save exited before transaction barrier"); })]);
      assert.equal(marker.toString(), "saving");
      child.kill("SIGKILL");
      assert.equal((await exited)[1], "SIGKILL");
    } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); }
    const reopened = new DatabaseSync(registry);
    assert.deepEqual(reopened.prepare(query).get(id), committed);
    assert.equal(reopened.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    reopened.close();
    assert.equal(cmd("save", binary), id);
    assert.equal(JSON.parse(cmd("inspect", id)).notes[0].text, "persistent");
    assert.equal(JSON.parse(cmd("verify", id)).status, "verified");
  });

  await check("failed-migration-rollback", ({ registry, env }) => {
    const db = new DatabaseSync(registry);
    db.exec("CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,info TEXT,report TEXT,source BLOB); CREATE TABLE investigations(id TEXT)");
    db.prepare("INSERT INTO projects VALUES(?,?,?,?,?)").run(id, "original", "{}", "{}", original);
    const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY name").all();
    db.close();
    const attempt = spawnSync(admin, ["list"], { env, encoding: "utf8", timeout: 15000 });
    assert.notEqual(attempt.status, 0);
    const reopened = new DatabaseSync(registry);
    assert.deepEqual(reopened.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY name").all(), schema);
    assert.deepEqual(Buffer.from(reopened.prepare("SELECT source FROM projects WHERE id=?").get(id).source), original);
    assert.equal(reopened.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    reopened.close();
  });
} finally { rmSync(root, { recursive:true, force:true }); }
console.log(JSON.stringify({ suite:"storage-integrity", results }, null, 2));
if (results.some((row) => !row.pass)) process.exitCode = 1;
