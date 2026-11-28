import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const baseline = process.argv[2];
if (!baseline) throw Error("Pass the built baseline checkout path");
const folder = mkdtempSync(join(tmpdir(), "ghost-8-upgrade-"));
const call = (launcher, ...args) => execFileSync(launcher, args, {
  env: { ...process.env, GHOST_STORE: folder }, encoding: "utf8", timeout: 30000,
}).trim();
const old = (...args) => call(resolve(baseline, "dist/ghost-project"), ...args);
const now = (...args) => call(resolve("dist/ghost-project"), ...args);

try {
  const fixture = resolve("fixtures/branches-arm64");
  const privateFile = resolve("fixtures/branches-x64");
  const id = old("approve", fixture);
  const privateId = old("save", privateFile);
  const snapshot = JSON.parse(old("inspect", id));
  const entry = snapshot.instructions[0].address;
  old("note", id, entry, "comment", "retained review");
  assert(["7.0.0", "8.0.0", "8.1.0"].includes(snapshot.info.engineRevision));
  assert.equal(now("save", fixture), id);
  assert.equal(now("save", privateFile), privateId);
  const refreshed = JSON.parse(now("inspect", id));
  assert.equal(refreshed.info.engineRevision, "10.0-titan.2");
  assert.equal(refreshed.notes.find((row) => row.address === entry).text, "retained review");
  assert.deepEqual(JSON.parse(now("list")), []);
  assert.deepEqual(JSON.parse(now("grant-review")).items.map((row) => row.id), [id]);
  now("grant-review-decide", id, "unreviewed", "keep");
  const list = JSON.parse(now("list"));
  assert(list.some((row) => row.id === id));
  assert(!list.some((row) => row.id === privateId));
  console.log("PASS saved " + snapshot.info.engineRevision + " snapshots refresh in place with original IDs, annotations and a reviewable historical grant");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
