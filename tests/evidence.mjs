import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  captureEvidence,
  createHypothesis,
  createInvestigation,
  getEvidence,
  installEvidence,
  investigationReport,
  linkEvidence,
  reviseEvidence,
  setHypothesisStatus,
} from "../server/evidence.mjs";
import { handleEvidenceAdmin } from "../server/evidence-admin.mjs";
import {
  evidenceOutputSchemas,
  registerEvidenceTools,
} from "../server/evidence-mcp.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-evidence-"));
const registry = join(dir, "projects.sqlite3");
const db = new DatabaseSync(registry);
try {
  db.exec(`PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
    CREATE TABLE projects(id TEXT PRIMARY KEY, report TEXT NOT NULL, source BLOB NOT NULL,
      report_revision INTEGER NOT NULL DEFAULT 0, source_hash TEXT, approved INTEGER NOT NULL DEFAULT 0);`);
  installEvidence(db);
  installEvidence(db);
  db.exec("COMMIT");
  function snapshot(file, id, ...args) {
    const report = JSON.parse(
      execFileSync("dist/GhostCLI", [file, ...args], { encoding: "utf8" }),
    );
    const bytes = readFileSync(file);
    const digest = createHash("sha256").update(bytes).digest("hex");
    db.prepare("INSERT INTO projects VALUES(?,?,?,0,?,0)").run(
      id,
      JSON.stringify(report),
      bytes,
      digest,
    );
    return { report, digest, bytes };
  }
  const project = "1".repeat(64),
    other = "2".repeat(64),
    author = "fixture reviewer";
  const original = snapshot("fixtures/branches-arm64", project);
  const lua = snapshot("fixtures/lua-source.lua", other, "lua");
  const anchor = original.report.instructions[0].address;
  let observation = captureEvidence(
    db,
    project,
    anchor,
    "Compiler fixture 100%",
    author,
  );
  const { id } = observation;
  assert.equal(observation.sourceSha256, original.digest);
  assert.equal(
    observation.observation.operation.bytes,
    original.report.instructions[0].bytes,
  );
  assert.equal(
    observation.noteProvenance.classification,
    "unverified annotation",
  );
  assert.equal(observation.shared, false);
  assert.throws(
    () => captureEvidence(db, project, "0xdead", "", author),
    /observed instruction/,
  );
  assert.throws(() => getEvidence(db, other, id), /unavailable/);
  const syntax = captureEvidence(
    db,
    other,
    lua.report.lua.ast[1].id,
    "",
    author,
  );
  assert.equal(syntax.observation.location.start, lua.report.lua.ast[1].start);
  assert.equal(syntax.observation.location.end, lua.report.lua.ast[1].end);
  assert.equal(syntax.observation.confidence, "parsed");
  db.prepare("UPDATE projects SET source=? WHERE id=?").run(
    Buffer.of(17),
    project,
  );
  assert.throws(
    () => captureEvidence(db, project, anchor, "", author),
    /recorded digest/,
  );
  db.prepare("UPDATE projects SET source=? WHERE id=?").run(
    original.bytes,
    project,
  );

  const { id: caseId } = createInvestigation(
    db,
    project,
    "Reference arithmetic",
    "Check the selected routine",
    author,
  );
  const { id: hypothesis } = createHypothesis(
    db,
    project,
    caseId,
    "This instruction compares two operands",
    author,
  );
  assert.throws(
    () =>
      linkEvidence(
        db,
        project,
        caseId,
        hypothesis,
        syntax.id,
        1,
        "supports",
        author,
      ),
    /revision unavailable/,
  );
  linkEvidence(db, project, caseId, hypothesis, id, 1, "supports", author);
  const contradiction = captureEvidence(
    db,
    project,
    anchor,
    "Competing interpretation",
    author,
  );
  linkEvidence(
    db,
    project,
    caseId,
    hypothesis,
    contradiction.id,
    1,
    "contradicts",
    author,
  );
  assert.deepEqual(investigationReport(db, project, caseId).competingEvidence, [
    hypothesis,
  ]);
  const admin = (action, ...args) => handleEvidenceAdmin(db, action, args);
  assert.equal(admin("inspect"), undefined);
  assert.throws(() => admin("evidence-history"), /Usage:/);
  const checkpoint = admin(
    "investigation-checkpoint",
    project,
    caseId,
    "Before review",
    author,
  );
  assert.deepEqual(checkpoint.hypothesisState, [
    { id: hypothesis, revision: 1, status: "pending" },
  ]);
  assert.equal(
    setHypothesisStatus(
      db,
      project,
      caseId,
      hypothesis,
      1,
      "inconclusive",
      author,
    ).revision,
    2,
  );
  assert.throws(
    () =>
      setHypothesisStatus(
        db,
        project,
        caseId,
        hypothesis,
        1,
        "confirmed",
        author,
      ),
    /revision conflict/,
  );
  assert.equal(
    admin("investigation-history", project, caseId, hypothesis).total,
    2,
  );

  const tools = new Map();
  const outputs = evidenceOutputSchemas(z);
  registerEvidenceTools(
    (name, desc, shape, fn) =>
      tools.set(name, (input) => {
        const data = fn(z.strictObject(shape).parse(input));
        assert.deepEqual(outputs[name].parse(data), data, name);
        return data;
      }),
    { db, project: z.string().length(64), z },
  );
  const call = (name, args) => tools.get(name)({ project, ...args });
  const reportArgs = { investigationId: caseId };
  assert.throws(() => call("get_evidence", { evidenceId: id }), /unavailable/);
  assert.throws(
    () => call("get_investigation_report", reportArgs),
    /unavailable/,
  );
  assert.equal(call("list_evidence").total, 0);
  admin("evidence-share", project, id, "on");
  admin("investigation-share", project, caseId, "on");
  assert.equal(call("list_evidence", { query: "%" }).total, 1);
  assert.equal(call("list_evidence", { query: "_" }).total, 0);
  assert.equal(call("get_evidence", { evidenceId: id }).id, id);
  assert.equal(call("list_investigations").total, 1);
  const sharedReport = call("get_investigation_report", reportArgs);
  assert.equal(sharedReport.progress.inconclusive, 1);
  assert.equal(sharedReport.links.total, 1);
  assert.deepEqual(sharedReport.competingEvidence, []);
  assert.equal(sharedReport.hypotheses.items[0].verification, "analyst status");
  assert.equal(sharedReport.checkpoints.items[0].id, checkpoint.id);

  const second = new DatabaseSync(registry, {
    enableForeignKeyConstraints: true,
  });
  try {
    observation = reviseEvidence(
      second,
      project,
      id,
      1,
      "Revised compiler fixture evidence",
      "next reviewer",
    );
    assert.equal(observation.revision, 2);
    assert.equal(observation.shared, false);
    assert.equal(
      getEvidence(db, project, id).observation.operation.bytes,
      original.report.instructions[0].bytes,
    );
    assert.throws(
      () => reviseEvidence(db, project, id, 1, "Conflict", author),
      /revision conflict/,
    );
    assert.equal(call("get_investigation_report", reportArgs).links.total, 0);
    assert.equal(admin("evidence-history", project, id).total, 2);
    assert.throws(
      () => call("get_evidence_history", { evidenceId: id }),
      /unavailable/,
    );
    const restored = handleEvidenceAdmin(
      second,
      "investigation-checkpoint-get",
      [project, caseId, checkpoint.id],
    );
    assert.deepEqual(restored.hypothesisState, checkpoint.hypothesisState);
  } finally {
    second.close();
  }
  admin("evidence-share", project, id, "on");
  assert.equal(
    call("get_evidence_history", { evidenceId: id, limit: 1 }).next,
    1,
  );
  assert.equal(
    call("get_evidence_history", { evidenceId: id, limit: 1, offset: 1 })
      .items[0].revision,
    1,
  );
  assert.equal(
    call("get_investigation_report", reportArgs).links.items[0]
      .evidenceRevision,
    1,
  );
  admin("evidence-share", project, contradiction.id, "on");
  assert.deepEqual(
    call("get_investigation_report", reportArgs).competingEvidence,
    [hypothesis],
  );
  admin(
    "investigation-status",
    project,
    caseId,
    hypothesis,
    "2",
    "pending",
    author,
  );
  assert.throws(
    () => call("get_investigation_report", reportArgs),
    /unavailable/,
  );
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  console.log(
    "Passed observed native and Lua locations, digest checks, revisions, attributed evidence, checkpoints, sharing, pagination and output schemas",
  );
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
