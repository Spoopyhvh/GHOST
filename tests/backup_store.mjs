import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, symlinkSync,
         readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = mkdtempSync(join(tmpdir(), "ghost-owned-registry-"));
const store = join(root, "store"), destination = join(root, "Verified backup Ω.sqlite3");
const admin = process.env.GHOST_ADMIN || fileURLToPath(new URL("../dist/ghost-project", import.meta.url));
const env = { ...process.env, GHOST_STORE: store };
const invoke = (...args) => execFileSync(admin, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const sql = (path, query) => JSON.parse(execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", path, query], { encoding: "utf8" }));
let db;
try {
  mkdirSync(store);
  invoke("library");
  const source = join(store, "projects.sqlite3");
  db = new DatabaseSync(source);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)");
  const baseFile = readFileSync(source);
  db.exec(`BEGIN;
    INSERT INTO projects(id,name,info,report,source,approved) VALUES
      ('approved','first','{}','{}',x'1122',1), ('private','second','{}','{}',x'3344',0);
    INSERT INTO evidence_records VALUES ('private','E1','hash','x86_64','test',0,'{}','owned observation','now',0);
    INSERT INTO evidence_revisions VALUES ('private','E1',1,'verified copy note','reviewer','now');
    COMMIT; BEGIN IMMEDIATE; UPDATE projects SET approved=0 WHERE id='approved';`);
  assert.deepEqual(readFileSync(source), baseFile);
  assert.ok(statSync(source + "-wal").size > 32);
  const receipt = JSON.parse(invoke("backup", destination));
  assert.equal(receipt.status, "verified");
  assert.equal(receipt.bytes, statSync(destination).size);
  assert.equal(statSync(destination).mode & 0o777, 0o600);
  assert.deepEqual(sql(destination, "SELECT id,approved,hex(source) AS bytes FROM projects ORDER BY id"),
                   [{ id: "approved", approved: 1, bytes: "1122" }, { id: "private", approved: 0, bytes: "3344" }]);
  assert.deepEqual(sql(destination, "SELECT r.id,r.shared,e.author,e.note FROM evidence_records r JOIN evidence_revisions e ON r.id=e.evidence"),
                   [{ id: "E1", shared: 0, author: "reviewer", note: "verified copy note" }]);
  assert.deepEqual(sql(destination, "PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
  assert.deepEqual(sql(destination, "PRAGMA journal_mode"), [{ journal_mode: "delete" }]);
  assert.deepEqual(readFileSync(source), baseFile);
  assert.equal(db.prepare("SELECT approved FROM projects WHERE id='approved'").get().approved, 0);
  db.exec("ROLLBACK");
  const before = readFileSync(destination);
  assert.throws(() => invoke("backup", destination));
  assert.deepEqual(readFileSync(destination), before);
  const link = join(root, "link"), missing = join(root, "absent");
  symlinkSync(destination, link);
  assert.throws(() => invoke("backup", link));
  symlinkSync(missing, join(root, "dangling"));
  assert.throws(() => invoke("backup", join(root, "dangling")));
  assert.ok(!existsSync(missing));
  const stale = join(root, "reserved.sqlite3");
  writeFileSync(stale + "-wal", "existing sidecar");
  assert.throws(() => invoke("backup", stale));
  assert.ok(!existsSync(stale));
  assert.equal(readFileSync(stale + "-wal", "utf8"), "existing sidecar");
  assert.throws(() => invoke("backup", join(root, "other.sqlite3-journal")));
  const race = join(root, "race.sqlite3");
  const attempts = await Promise.allSettled([0, 1].map(() => promisify(execFile)(admin, ["backup", race], { env })));
  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.deepEqual(sql(race, "PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO notes VALUES('missing','0x10','comment','orphan')");
  const failed = join(root, "failed.sqlite3");
  assert.throws(() => invoke("backup", failed), /Snapshot failed SQLite verification/);
  assert.ok(!existsSync(failed));
  assert.ok(!readdirSync(root).some(name => name.startsWith(".ghost-backup-")));
  const legacy = join(root, "legacy");
  mkdirSync(legacy);
  const legacyPath = join(legacy, "projects.sqlite3");
  const old = new DatabaseSync(legacyPath);
  old.exec("CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES('old-id')");
  old.close();
  const legacyBytes = readFileSync(legacyPath);
  const legacyCopy = join(root, "legacy-snapshot.sqlite3");
  execFileSync(admin, ["backup", legacyCopy], { env: { ...env, GHOST_STORE: legacy } });
  assert.deepEqual(readFileSync(legacyPath), legacyBytes);
  assert.deepEqual(sql(legacyCopy, "SELECT id FROM projects"), [{ id: "old-id" }]);
  assert.deepEqual(sql(legacyCopy, "SELECT name FROM pragma_table_info('projects')"), [{ name: "id" }]);
  console.log(JSON.stringify({ status: "passed", bytes: receipt.bytes, pages: receipt.pages, preservedUnmigratedSchema: true,
    ownerMode: "0600", committedWalRows: 2, excludedPendingApprovalChanges: 1,
    independentReader: "/usr/bin/sqlite3", privateEvidenceRevision: true, danglingForeignKeyPreventedPublication: true,
    noClobber: ["existing", "symlink", "dangling symlink", "stale sidecar", "reserved sidecar name", "concurrent publication"] }, null, 2));
} finally {
  db?.close();
  rmSync(root, { recursive: true, force: true });
}
