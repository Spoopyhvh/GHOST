import { createHash, randomUUID } from "node:crypto";
export { installEvidence } from "./evidence-schema.mjs";

const maxRecords = 4096;
const maxInvestigations = 128;
const maxHypotheses = 128;
const maxRevisions = 128;
const maxLinks = 1024;
const maxCheckpoints = 64;

export const recordId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const projectId = /^[a-f0-9]{64}$/;
const statuses = ["pending", "confirmed", "rejected", "inconclusive"];
const userAttribution = "Local operator label";

function expectId(value, pattern = recordId) {
  if (typeof value !== "string" || !pattern.test(value))
    throw Error("Invalid identifier");
  return value;
}

function expectText(value, name, max, optional = false) {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (!optional && !value.trim()) ||
    /[\u0000-\u0008\u000e-\u001f\u007f]/.test(value)
  )
    throw Error("Invalid " + name);
  return value;
}

function expectRevision(revision) {
  if (
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    revision > maxRevisions
  )
    throw Error("Invalid revision");
  return revision;
}

function date() {
  return new Date().toISOString();
}

function transaction(db, mode, action) {
  db.exec(mode === "write" ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function paginated(db, from, args, columns, order, options) {
  const { offset = 0, limit = 32 } = options;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 1_000_000 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 128
  )
    throw Error("Invalid evidence pagination");
  const { n: total } = db.prepare("SELECT count(*) AS n " + from).get(...args);
  const items = db
    .prepare(
      "SELECT " +
        columns +
        " " +
        from +
        " ORDER BY " +
        order +
        " LIMIT ? OFFSET ?",
    )
    .all(...args, limit, offset)
    .map((row) => ({ ...row }));
  return {
    items,
    total,
    next: offset + items.length < total ? offset + items.length : null,
  };
}

function cap(db, from, args, limit, name) {
  const { n } = db.prepare("SELECT count(*) AS n " + from).get(...args);
  if (n >= limit) throw Error(name + " limit reached");
}

function projectSnapshot(db, project) {
  const row = db
    .prepare(
      "SELECT report,report_revision,source_hash,source FROM projects WHERE id=?",
    )
    .get(project);
  if (!row) throw Error("Unknown project");
  const sha = createHash("sha256").update(row.source).digest("hex");
  if (row.source_hash && row.source_hash !== sha)
    throw Error("Stored snapshot bytes do not match the recorded digest");
  return {
    sha,
    source: Buffer.from(row.source.buffer, row.source.byteOffset, row.source.byteLength),
    report: JSON.parse(row.report),
    reportRevision: row.report_revision,
  };
}

function observedAnchor(report, source, input) {
  if (typeof input !== "string") throw Error("Invalid location");
  if (/^0x[0-9a-f]{1,16}$/i.test(input)) {
    const address = "0x" + BigInt(input).toString(16);
    const instruction = report.instructions?.find(
      (row) => row.address === address,
    );
    if (!instruction)
      throw Error("Location must be an observed instruction start");
    const { offset, size, bytes } = instruction;
    const start = typeof offset === "string" && /^0x[0-9a-f]{1,16}$/i.test(offset)
      ? Number(offset) : NaN;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size < 1 ||
        start > source.length - size || source.toString("hex", start, start + size) !== bytes)
      throw Error("Instruction evidence disagrees with the stored source bytes");
    return {
      anchor: address,
      kind: "native-instruction",
      confidence: "decoded",
      decoder: report.info.decoder ?? null,
      location: { address },
      operation: {
        mnemonic: instruction.mnemonic,
        operands: instruction.operands,
        size: instruction.size,
        fileOffset: instruction.offset,
        bytes: instruction.bytes,
      },
    };
  }
  if (/^n[0-9]{1,8}$/.test(input)) {
    const node = report.lua?.ast?.find((row) => row.id === input);
    if (
      !node ||
      !Number.isSafeInteger(node.start) ||
      !Number.isSafeInteger(node.end) ||
      node.start < 0 || node.end < node.start || node.end > source.length
    )
      throw Error("Location must identify a parsed Lua syntax node");
    return {
      anchor: input,
      kind: "lua-syntax",
      confidence: "parsed",
      decoder: "GhostLua",
      location: {
        start: node.start,
        end: node.end,
        line: node.line,
        column: node.column,
        unit: "byte",
      },
      operation: { type: node.type, nodeId: node.id },
    };
  }
  throw Error("Expected an instruction address or Lua syntax node identifier");
}

export function captureEvidence(db, project, input, note, label) {
  expectId(project, projectId);
  expectText(note, "note", 1024, true);
  expectText(label, "author label", 80);
  // Hash and resolve outside a writer transaction. Check the exact report
  // revision again under the write lock before publishing the observation.
  const { sha, source, report, reportRevision } = projectSnapshot(db, project);
  const observation = observedAnchor(report, source, input);
  const id = randomUUID(),
    createdAt = date();
  transaction(db, "write", () => {
    const row = db
      .prepare("SELECT report_revision FROM projects WHERE id=?")
      .get(project);
    if (!row || row.report_revision !== reportRevision)
      throw Error(
        "Snapshot changed during evidence capture. Retry with the new snapshot.",
      );
    cap(
      db,
      "FROM evidence_records WHERE project=?",
      [project],
      maxRecords,
      "Evidence records",
    );
    db.prepare("INSERT INTO evidence_records VALUES(?,?,?,?,?,?,?,?,?,0)").run(
      project,
      id,
      sha,
      report.info.architecture,
      report.info.engineRevision ?? null,
      reportRevision,
      observation.anchor,
      JSON.stringify(observation),
      createdAt,
    );
    db.prepare("INSERT INTO evidence_revisions VALUES(?,?,1,?,?,?)").run(
      project,
      id,
      note,
      label,
      createdAt,
    );
  });
  return getEvidence(db, project, id);
}

const evidenceColumns =
  "e.id,e.project,e.source_sha256 AS sourceSha256,e.architecture,e.engine_revision AS engineRevision," +
  "e.report_revision AS reportRevision,e.anchor,e.observation,e.created_at AS capturedAt,e.shared," +
  "r.revision,r.note,r.author,r.created_at AS revisedAt";
const evidenceFrom =
  "FROM evidence_records e JOIN evidence_revisions r ON e.project=r.project AND e.id=r.evidence" +
  " AND r.revision=(SELECT MAX(prior.revision) FROM evidence_revisions prior" +
  " WHERE prior.project=e.project AND prior.evidence=e.id)";

function evidenceObject(row) {
  return {
    ...row,
    shared: Boolean(row.shared),
    observation: JSON.parse(row.observation),
    noteProvenance: {
      classification: "unverified annotation",
      attribution: userAttribution,
    },
  };
}

function mustEvidence(db, project, id, sharedOnly) {
  expectId(project, projectId);
  expectId(id);
  const row = db
    .prepare(
      "SELECT " +
        evidenceColumns +
        " " +
        evidenceFrom +
        " WHERE e.project=? AND e.id=? AND (?=0 OR e.shared=1)",
    )
    .get(project, id, Number(sharedOnly));
  if (!row) throw Error("Evidence unavailable");
  return row;
}

export function getEvidence(db, project, id, sharedOnly = false) {
  return evidenceObject(mustEvidence(db, project, id, sharedOnly));
}

export function listEvidence(db, project, options = {}) {
  expectId(project, projectId);
  const query = expectText(options.query ?? "", "evidence query", 128, true);
  const from =
    evidenceFrom +
    " WHERE e.project=? AND (?=0 OR e.shared=1)" +
    " AND (?='' OR instr(lower(r.note),lower(?))>0 OR instr(lower(e.anchor),lower(?))>0)";
  return transaction(db, "read", () => {
    const page = paginated(
      db,
      from,
      [project, Number(Boolean(options.sharedOnly)), query, query, query],
      evidenceColumns,
      "e.created_at DESC,e.id",
      options,
    );
    return { ...page, items: page.items.map(evidenceObject) };
  });
}

export function historyEvidence(db, project, id, options = {}) {
  return transaction(db, "read", () => {
    mustEvidence(db, project, id, Boolean(options.sharedOnly));
    const page = paginated(
      db,
      "FROM evidence_revisions WHERE project=? AND evidence=?",
      [project, id],
      "revision,note,author,created_at AS createdAt",
      "revision DESC",
      options,
    );
    return {
      ...page,
      evidenceId: id,
      provenance: "Unverified annotations with local operator labels",
    };
  });
}

export function reviseEvidence(db, project, id, expectedRevision, note, label) {
  expectRevision(expectedRevision);
  expectText(note, "note", 1024, true);
  expectText(label, "author label", 80);
  return transaction(db, "write", () => {
    const current = mustEvidence(db, project, id, false);
    if (current.revision !== expectedRevision)
      throw Error("Evidence revision conflict");
    if (expectedRevision >= maxRevisions)
      throw Error("Evidence revision limit reached");
    db.prepare("INSERT INTO evidence_revisions VALUES(?,?,?,?,?,?)").run(
      project,
      id,
      expectedRevision + 1,
      note,
      label,
      date(),
    );
    db.prepare(
      "UPDATE evidence_records SET shared=0 WHERE project=? AND id=?",
    ).run(project, id);
    return getEvidence(db, project, id);
  });
}

export function setRecordSharing(db, type, project, id, shared) {
  expectId(project, projectId);
  expectId(id);
  if (
    !["evidence", "investigation"].includes(type) ||
    typeof shared !== "boolean"
  )
    throw Error("Invalid sharing request");
  const table = type === "evidence" ? "evidence_records" : "investigations";
  if (
    !db
      .prepare("UPDATE " + table + " SET shared=? WHERE project=? AND id=?")
      .run(Number(shared), project, id).changes
  )
    throw Error("Record unavailable");
  return { id, project, shared };
}

const investigationColumns =
  "id,project,title,objective,author,created_at AS createdAt,shared";

function investigationObject(row) {
  return { ...row, shared: Boolean(row.shared), attribution: userAttribution };
}

function mustInvestigation(db, project, id, sharedOnly) {
  expectId(project, projectId);
  expectId(id);
  const row = db
    .prepare(
      "SELECT " +
        investigationColumns +
        " FROM investigations WHERE project=? AND id=? AND (?=0 OR shared=1)",
    )
    .get(project, id, Number(sharedOnly));
  if (!row) throw Error("Investigation unavailable");
  return investigationObject(row);
}

export function listInvestigations(db, project, options = {}) {
  expectId(project, projectId);
  return transaction(db, "read", () => {
    const page = paginated(
      db,
      "FROM investigations WHERE project=? AND (?=0 OR shared=1)",
      [project, Number(Boolean(options.sharedOnly))],
      investigationColumns,
      "created_at DESC,id",
      options,
    );
    return { ...page, items: page.items.map(investigationObject) };
  });
}

export function createInvestigation(db, project, title, objective, label) {
  expectId(project, projectId);
  expectText(title, "investigation title", 128);
  expectText(objective, "investigation objective", 1024);
  expectText(label, "author label", 80);
  const id = randomUUID();
  return transaction(db, "write", () => {
    if (!db.prepare("SELECT 1 FROM projects WHERE id=?").get(project))
      throw Error("Unknown project");
    cap(
      db,
      "FROM investigations WHERE project=?",
      [project],
      maxInvestigations,
      "Investigations",
    );
    db.prepare("INSERT INTO investigations VALUES(?,?,?,?,?,?,0)").run(
      project,
      id,
      title,
      objective,
      label,
      date(),
    );
    return mustInvestigation(db, project, id, false);
  });
}

const currentHypotheses =
  "FROM hypothesis_revisions h WHERE h.project=? AND h.investigation=?" +
  " AND h.revision=(SELECT MAX(prior.revision) FROM hypothesis_revisions prior" +
  " WHERE prior.project=h.project AND prior.investigation=h.investigation AND prior.hypothesis=h.hypothesis)";
const hypothesisColumns =
  "h.hypothesis AS id,h.revision,h.claim,h.status,h.note,h.author,h.created_at AS createdAt";

function mustHypothesis(db, project, investigation, hypothesis) {
  expectId(hypothesis);
  const row = db
    .prepare(
      "SELECT " +
        hypothesisColumns +
        " " +
        currentHypotheses +
        " AND h.hypothesis=?",
    )
    .get(project, investigation, hypothesis);
  if (!row) throw Error("Hypothesis unavailable");
  return row;
}

function privateInvestigation(db, project, id) {
  db.prepare("UPDATE investigations SET shared=0 WHERE project=? AND id=?").run(
    project,
    id,
  );
}

function hypothesisObject(row) {
  return {
    ...row,
    verification: "analyst status",
    attribution: userAttribution,
  };
}

export function createHypothesis(db, project, investigation, claim, label) {
  expectText(claim, "hypothesis", 1024);
  expectText(label, "author label", 80);
  const id = randomUUID();
  return transaction(db, "write", () => {
    mustInvestigation(db, project, investigation, false);
    cap(
      db,
      "FROM investigation_hypotheses WHERE project=? AND investigation=?",
      [project, investigation],
      maxHypotheses,
      "Hypotheses",
    );
    db.prepare("INSERT INTO investigation_hypotheses VALUES(?,?,?)").run(
      project,
      investigation,
      id,
    );
    db.prepare(
      "INSERT INTO hypothesis_revisions VALUES(?,?,?,1,?,'pending','',?,?)",
    ).run(project, investigation, id, claim, label, date());
    privateInvestigation(db, project, investigation);
    return hypothesisObject(mustHypothesis(db, project, investigation, id));
  });
}

export function setHypothesisStatus(
  db,
  project,
  investigation,
  hypothesis,
  expectedRevision,
  status,
  label,
  note = "",
) {
  expectRevision(expectedRevision);
  if (!statuses.includes(status)) throw Error("Invalid hypothesis status");
  expectText(label, "author label", 80);
  expectText(note, "revision note", 1024, true);
  return transaction(db, "write", () => {
    mustInvestigation(db, project, investigation, false);
    const current = mustHypothesis(db, project, investigation, hypothesis);
    if (current.revision !== expectedRevision)
      throw Error("Hypothesis revision conflict");
    if (expectedRevision >= maxRevisions)
      throw Error("Hypothesis revision limit reached");
    db.prepare(
      "INSERT INTO hypothesis_revisions VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(
      project,
      investigation,
      hypothesis,
      expectedRevision + 1,
      current.claim,
      status,
      note,
      label,
      date(),
    );
    privateInvestigation(db, project, investigation);
    return hypothesisObject(
      mustHypothesis(db, project, investigation, hypothesis),
    );
  });
}

export function linkEvidence(
  db,
  project,
  investigation,
  hypothesis,
  evidence,
  revision,
  relation,
  label,
) {
  expectId(evidence);
  expectRevision(revision);
  if (!["supports", "contradicts"].includes(relation))
    throw Error("Invalid evidence relationship");
  expectText(label, "author label", 80);
  return transaction(db, "write", () => {
    mustInvestigation(db, project, investigation, false);
    mustHypothesis(db, project, investigation, hypothesis);
    if (
      !db
        .prepare(
          "SELECT 1 FROM evidence_revisions WHERE project=? AND evidence=? AND revision=?",
        )
        .get(project, evidence, revision)
    )
      throw Error("Evidence revision unavailable");
    cap(
      db,
      "FROM investigation_links WHERE project=? AND investigation=?",
      [project, investigation],
      maxLinks,
      "Evidence links",
    );
    const createdAt = date();
    db.prepare("INSERT INTO investigation_links VALUES(?,?,?,?,?,?,?,?)").run(
      project,
      investigation,
      hypothesis,
      evidence,
      revision,
      relation,
      label,
      createdAt,
    );
    privateInvestigation(db, project, investigation);
    return {
      hypothesis,
      evidence,
      evidenceRevision: revision,
      relation,
      author: label,
      createdAt,
    };
  });
}

export function checkpointInvestigation(
  db,
  project,
  investigation,
  label,
  author,
) {
  expectText(label, "checkpoint label", 128);
  expectText(author, "author label", 80);
  const id = randomUUID();
  return transaction(db, "write", () => {
    mustInvestigation(db, project, investigation, false);
    cap(
      db,
      "FROM investigation_checkpoints WHERE project=? AND investigation=?",
      [project, investigation],
      maxCheckpoints,
      "Checkpoints",
    );
    const state = db
      .prepare(
        "SELECT h.hypothesis AS id,h.revision,h.status " +
          currentHypotheses +
          " ORDER BY h.hypothesis",
      )
      .all(project, investigation)
      .map((row) => ({ ...row }));
    const createdAt = date();
    db.prepare(
      "INSERT INTO investigation_checkpoints VALUES(?,?,?,?,?,?,?)",
    ).run(
      project,
      investigation,
      id,
      label,
      author,
      createdAt,
      JSON.stringify(state),
    );
    privateInvestigation(db, project, investigation);
    return {
      id,
      project,
      investigation,
      label,
      author,
      createdAt,
      hypothesisState: state,
    };
  });
}

export function investigationReport(db, project, id, options = {}) {
  const sharedOnly = Boolean(options.sharedOnly);
  return transaction(db, "read", () => {
    const investigation = mustInvestigation(db, project, id, sharedOnly);
    const counts = new Map(
      db
        .prepare(
          "SELECT h.status, COUNT(*) AS count " +
            currentHypotheses +
            " GROUP BY h.status",
        )
        .all(project, id)
        .map((row) => [row.status, row.count]),
    );
    const hypotheses = paginated(
      db,
      currentHypotheses,
      [project, id],
      hypothesisColumns,
      "h.created_at DESC,h.hypothesis",
      options,
    );
    const linksFrom =
      "FROM investigation_links l JOIN evidence_records e ON e.project=l.project AND e.id=l.evidence" +
      " WHERE l.project=? AND l.investigation=? AND (?=0 OR e.shared=1)";
    const links = paginated(
      db,
      linksFrom,
      [project, id, Number(sharedOnly)],
      "l.hypothesis,l.evidence,l.evidence_revision AS evidenceRevision,l.relation,l.author,l.created_at AS createdAt",
      "l.created_at DESC,l.hypothesis,l.evidence,l.evidence_revision,l.relation",
      options,
    );
    const competing = db
      .prepare(
        "SELECT l.hypothesis " +
          linksFrom +
          " GROUP BY l.hypothesis HAVING COUNT(DISTINCT l.relation)=2 ORDER BY l.hypothesis",
      )
      .all(project, id, Number(sharedOnly))
      .map((row) => row.hypothesis);
    const checkpoints = paginated(
      db,
      "FROM investigation_checkpoints WHERE project=? AND investigation=?",
      [project, id],
      "id,label,author,created_at AS createdAt",
      "created_at DESC,id",
      options,
    );
    const progress = Object.fromEntries(
      statuses.map((status) => [status, counts.get(status) ?? 0]),
    );
    return {
      investigation,
      progress,
      hypotheses: {
        ...hypotheses,
        items: hypotheses.items.map(hypothesisObject),
      },
      links,
      checkpoints,
      competingEvidence: competing,
      provenance: "Saved observations and unverified analyst conclusions",
    };
  });
}

export function getInvestigationCheckpoint(
  db,
  project,
  investigation,
  checkpoint,
) {
  expectId(checkpoint);
  mustInvestigation(db, project, investigation, false);
  const row = db
    .prepare(
      "SELECT id,label,author,created_at AS createdAt,state" +
        " FROM investigation_checkpoints WHERE project=? AND investigation=? AND id=?",
    )
    .get(project, investigation, checkpoint);
  if (!row) throw Error("Checkpoint unavailable");
  const { state, ...fields } = row;
  return {
    ...fields,
    hypothesisState: JSON.parse(state),
    attribution: userAttribution,
  };
}

export function historyHypothesis(
  db,
  project,
  investigation,
  hypothesis,
  options = {},
) {
  return transaction(db, "read", () => {
    mustInvestigation(db, project, investigation, false);
    mustHypothesis(db, project, investigation, hypothesis);
    const result = paginated(
      db,
      "FROM hypothesis_revisions WHERE project=? AND investigation=? AND hypothesis=?",
      [project, investigation, hypothesis],
      "revision,claim,status,note,author,created_at AS createdAt",
      "revision DESC",
      options,
    );
    return {
      ...result,
      items: result.items.map(hypothesisObject),
      hypothesisId: hypothesis,
    };
  });
}
