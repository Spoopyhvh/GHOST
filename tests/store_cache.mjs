import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "ghost-cache-"));
const input = join(dir, "example.bin");
writeFileSync(input, Buffer.from("1f2003d5c0035fd6", "hex"));
process.env.GHOST_STORE = dir;
const modulePath = pathToFileURL(
  resolve(process.argv[2] ?? "server/store.mjs"),
);
const { approve, db } = await import(modulePath.href);
let peer;
try {
  const id = approve(input, "arm64", "0", false);
  const state = () =>
    db
      .prepare("SELECT approved, report_revision FROM projects WHERE id=?")
      .get(id);
  const first = state();
  assert.equal(first.approved, 0);
  peer = new DatabaseSync(join(dir, "projects.sqlite3"));
  peer.exec("BEGIN IMMEDIATE");
  try {
    db.exec("PRAGMA busy_timeout=0");
    assert.equal(approve(input, "arm64", "0", false), id);
    assert.deepEqual(state(), first);
  } finally {
    peer.exec("ROLLBACK");
  }
  assert.equal(approve(input, "arm64", "0", true), id);
  assert.equal(state().approved, 1);
  assert.equal(state().report_revision, first.report_revision);
  peer.exec("BEGIN IMMEDIATE");
  try {
    assert.equal(approve(input, "arm64", "0", true), id);
    assert.equal(state().approved, 1);
  } finally {
    peer.exec("ROLLBACK");
  }

  db.prepare("UPDATE projects SET approved=0 WHERE id=?").run(id);
  assert.equal(approve(input, "arm64", "0", false), id);
  assert.equal(state().approved, 0);
  process.env.GHOST_EXPECT_ID = "a".repeat(64);
  assert.throws(() => approve(input, "arm64", "0", true), /file has changed/);
  assert.equal(state().approved, 0);
  console.log(
    "Passed cache reads under a concurrent write transaction, explicit grants and expected-ID checks",
  );
} finally {
  peer?.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
