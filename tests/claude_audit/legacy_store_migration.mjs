// GHOST 9.1 independent migration check from a store written by the actual
// GHOST 8.1 release code (GHOST_BASELINE_ROOT points to an 8.1 checkout with
// its GhostCLI built). Uses disposable stores only.
//
// Requirements checked:
//  - historical approvals are held (default deny) after the 9.1 upgrade
//  - project IDs, names, notes, evidence and sharing flags are preserved
//  - MCP sees nothing until the operator decides "keep"; then only that one
//  - re-approval through the CLI is blocked while a grant is held
//  - an 8.1 server opened on the migrated store also denies access
//  - a failed (interrupted) migration leaves the original store intact
// Usage: GHOST_BASELINE_ROOT=/path/to/8.1 node tests/claude_audit/legacy_store_migration.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const old = process.env.GHOST_BASELINE_ROOT;
if (!old) { console.log("SKIP set GHOST_BASELINE_ROOT to a built 8.1 checkout"); process.exit(0); }
const root = resolve(".");
const temp = mkdtempSync(join(tmpdir(), "ghost-legacy-"));
const store = join(temp, "store");
const env = { ...process.env, GHOST_STORE: store };
const node = process.execPath;
const oldAdmin = (...a) => execFileSync(node, [join(old, "server/admin.mjs"), ...a], { env, encoding: "utf8" }).trim();
const newAdmin = (...a) => execFileSync(node, [join(root, "server/admin.mjs"), ...a], { env, encoding: "utf8" }).trim();
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const mcpList = async (server) => {
  const c = new Client({ name: "legacy", version: "1" });
  await c.connect(new StdioClientTransport({ command: node, args: [server], env, stderr: "ignore" }));
  const r = await c.callTool({ name: "ghost_list_projects", arguments: {} });
  await c.close();
  return r.structuredContent.data.items.map((p) => p.id);
};
const report = {};
try {
  const a = join(temp, "alpha.o"), b = join(temp, "beta.o"), c = join(temp, "gamma.o");
  writeFileSync(join(temp, "a.c"), "int alpha(int x){return x+1;}\n");
  writeFileSync(join(temp, "b.c"), "int beta(int x){return x*2;}\n");
  writeFileSync(join(temp, "c.c"), "int gamma(int x){return x-3;}\n");
  for (const [src, obj] of [["a.c", a], ["b.c", b], ["c.c", c]])
    execFileSync("/usr/bin/clang", ["-arch", "arm64", "-c", join(temp, src), "-o", obj]);
  // 8.1 writes the store: two approved projects, one saved privately.
  const idA = oldAdmin("approve", a), idB = oldAdmin("approve", b), idC = oldAdmin("save", c);
  oldAdmin("note", idA, "0x0", "name", "legacy_alpha_name");
  const ev = JSON.parse(oldAdmin("evidence-capture", idA, "0x0", "legacy shared note", "tester"));
  oldAdmin("evidence-share", idA, ev.id, "on");
  const priv = JSON.parse(oldAdmin("evidence-capture", idA, "0x0", "legacy private note", "tester"));
  assert.deepEqual((await mcpList(join(old, "server/ghost.mjs"))).sort(), [idA, idB].sort());
  const before = new DatabaseSync(join(store, "projects.sqlite3"));
  const snapshot = before.prepare("SELECT id,name,approved,source_hash FROM projects ORDER BY id").all();
  before.close();

  // Interrupted-migration safety: a read-only copy cannot be migrated and must
  // come back byte-identical with no partial schema.
  const ro = join(temp, "ro"); execFileSync("/bin/mkdir", [ro]);
  execFileSync(node, [join(old, "server/admin.mjs"), "list"], { env: { ...env, GHOST_STORE: store } }); // checkpoint WAL
  copyFileSync(join(store, "projects.sqlite3"), join(ro, "projects.sqlite3"));
  chmodSync(join(ro, "projects.sqlite3"), 0o400); chmodSync(ro, 0o500);
  const roHash = digest(join(ro, "projects.sqlite3"));
  const failed = spawnSync(node, [join(root, "server/admin.mjs"), "list"], { env: { ...env, GHOST_STORE: ro }, encoding: "utf8" });
  assert.notEqual(failed.status, 0, "migration on a read-only store unexpectedly succeeded");
  assert.equal(digest(join(ro, "projects.sqlite3")), roHash, "failed migration modified the original store");
  chmodSync(ro, 0o700);
  report.failedMigrationPreservedOriginal = true;

  // 9.1 opens the same store.
  const listed = JSON.parse(newAdmin("library"));
  assert.deepEqual(listed.map((p) => p.id).sort(), [idA, idB, idC].sort(), "project identities changed");
  assert(listed.every((p) => p.approved === 0), "a historical approval survived the upgrade");
  assert.deepEqual(await mcpList(join(root, "server/ghost.mjs")), [], "MCP exposed a held legacy grant");
  const review = JSON.parse(newAdmin("grant-review"));
  assert.deepEqual(review.items.map((r) => r.id).sort(), [idA, idB].sort());
  assert(review.items.every((r) => r.state === "unreviewed"));
  // Re-approval is blocked while held.
  const reapprove = spawnSync(node, [join(root, "server/admin.mjs"), "approve", a], { env, encoding: "utf8" });
  assert.notEqual(reapprove.status, 0, "CLI re-approval bypassed the legacy review hold");
  // The 8.1 server on the migrated store also denies.
  assert.deepEqual(await mcpList(join(old, "server/ghost.mjs")), [], "8.1 server read a held grant");
  // Keep only A.
  newAdmin("grant-review-decide", idA, "unreviewed", "keep");
  newAdmin("grant-review-decide", idB, "unreviewed", "revoke");
  assert.deepEqual(await mcpList(join(root, "server/ghost.mjs")), [idA]);
  // Data preservation.
  const after = new DatabaseSync(join(store, "projects.sqlite3"));
  const rows = after.prepare("SELECT id,name,source_hash FROM projects ORDER BY id").all();
  assert.deepEqual(rows.map(({ id, name, source_hash }) => ({ id, name, source_hash })),
    snapshot.map(({ id, name, source_hash }) => ({ id, name, source_hash })));
  assert.equal(after.prepare("SELECT text FROM notes WHERE project=? AND kind='name'").get(idA).text, "legacy_alpha_name");
  const shared = Object.fromEntries(after.prepare("SELECT id,shared FROM evidence_records WHERE project=?").all(idA).map((r) => [r.id, r.shared]));
  assert.equal(shared[ev.id], 1, "explicit evidence sharing decision lost");
  assert.equal(shared[priv.id], 0, "private evidence became shared");
  after.close();
  Object.assign(report, { projects: 3, heldAfterUpgrade: 2, mcpBeforeReview: 0, keptAfterReview: 1,
    reapprovalBlocked: true, oldServerDenied: true, notesPreserved: true, evidenceSharingPreserved: true });
  console.log(JSON.stringify(report));
  console.log("PASS 8.1 store upgraded with default-deny grants, preserved identities, notes and record-level sharing");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
