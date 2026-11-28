// Verify a real, restorable 8.0 workspace using disposable file-backed registries.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const baseline = process.argv[2];
if (!baseline) throw Error("Pass the built 8.0 checkout");
const root = mkdtempSync(join(tmpdir(), "ghost-restore-"));
const original = join(root, "original folder"), restored = join(root, "review – copy");
mkdirSync(original);
mkdirSync(restored);
const admin = (checkout, store) => (...args) => execFileSync(
  resolve(checkout, "dist/ghost-project"), args,
  { env: { ...process.env, GHOST_STORE: store }, encoding: "utf8", timeout: 15000 },
).trim();
const old = admin(baseline, original), now = admin(".", restored);
const fixture = resolve(baseline, "fixtures/joins-arm64.o");
const bytes = readFileSync(fixture);
const parse = JSON.parse;
let live;
try {
  const project = old("approve", fixture);
  const privateProject = old("save", fixture, "auto", "0", "4096");
  assert.notEqual(project, privateProject);
  live = new DatabaseSync(join(original, "projects.sqlite3"));
  const report = parse(old("inspect", project));
  assert.equal(report.info.engineRevision, "8.0.0");
  const address = report.instructions[0].address, author = "fixture reviewer";
  old("note", project, address, "comment", "first revision");
  old("note", project, address, "comment", "second revision");
  const evidence = parse(old("evidence-capture", project, address, "observed", author));
  old("evidence-revise", project, evidence.id, "1", "latest", author);
  const investigation = parse(old("investigation-create", project, "test review", "preserve checkpoint", author));
  const hypothesis = parse(old("investigation-hypothesis", project, investigation.id, "a possibility", author));
  old("investigation-link", project, investigation.id, hypothesis.id, evidence.id, "2", "supports", author);
  const checkpoint = parse(old("investigation-checkpoint", project, investigation.id, "test boundary", author));
  old("offline");
  // The live connection holds the WAL open while the real local backup tool copies it.
  execFileSync("/usr/bin/sqlite3", [join(original, "projects.sqlite3"), ".backup projects.sqlite3"],
    { cwd: restored, timeout: 10000 });
  live.close();
  live = null;
  assert.equal(now("save", fixture), project);
  assert.equal(now("save", fixture, "auto", "0", "4096"), privateProject);
  const refreshed = parse(now("inspect", project));
  assert.equal(refreshed.info.engineRevision, "10.0-titan.2");
  assert.equal(refreshed.notes[0].text, "second revision");
  assert.equal(now("undo", project).length > 0, true);
  assert.equal(parse(now("inspect", project)).notes[0].text, "first revision");
  now("redo", project);
  assert.equal(parse(now("inspect", project)).notes[0].text, "second revision");
  assert.deepEqual(parse(now("list")), []);
  assert.deepEqual(parse(now("grant-review")).items.map((row) => row.id), [project]);
  now("grant-review-decide", project, "unreviewed", "keep");
  assert.deepEqual(parse(now("list")).map((row) => row.id), [project]);
  assert.equal(parse(now("privacy")).offline, true);
  const revisions = parse(now("evidence-history", project, evidence.id));
  assert.deepEqual(revisions.items.map(({revision,note})=>[revision,note]), [[2,"latest"],[1,"observed"]]);
  const recovered = parse(now("evidence-get", project, evidence.id));
  assert.equal(recovered.reportRevision, evidence.reportRevision);
  assert.equal(recovered.engineRevision, "8.0.0");
  assert.equal(recovered.sourceSha256, evidence.sourceSha256);
  assert.equal(recovered.shared, false);
  const state = parse(now("investigation-report", project, investigation.id));
  assert.equal(state.investigation.shared, false);
  assert.equal(state.links.items[0].evidenceRevision, 2);
  assert.deepEqual(parse(now("investigation-checkpoint-get", project, investigation.id, checkpoint.id)).hypothesisState,
    checkpoint.hypothesisState);
  assert.equal(parse(old("inspect", project)).info.engineRevision, "8.0.0");
  assert.deepEqual(readFileSync(fixture), bytes);
  console.log(JSON.stringify({ suite: "live-8.0-backup-restore", pass: true,
    restoredEngine: refreshed.info.engineRevision, historicalEvidenceEngine: recovered.engineRevision,
    stableProjects: 2, publicProjects: 1, evidenceRevisions: 2, retainedCheckpoints: 1, originalIntact: true }, null, 2));
} finally {
  live?.close();
  rmSync(root,{ recursive:true, force:true });
}
