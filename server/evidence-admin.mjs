import {
  captureEvidence,
  checkpointInvestigation,
  createHypothesis,
  createInvestigation,
  getEvidence,
  getInvestigationCheckpoint,
  historyEvidence,
  historyHypothesis,
  investigationReport,
  linkEvidence,
  listEvidence,
  listInvestigations,
  reviseEvidence,
  setHypothesisStatus,
  setRecordSharing,
} from "./evidence.mjs";

function integer(value) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,6})$/.test(value))
    throw Error("Expected an integer");
  return Number(value);
}

function sharing(value) {
  if (value === "on") return true;
  if (value === "off") return false;
  throw Error("Expected on or off");
}

function page(offset = "0", limit = "32") {
  return { offset: integer(offset), limit: integer(limit) };
}

const handlers = new Map([
  [
    "evidence-capture",
    [
      "PROJECT ANCHOR NOTE AUTHOR",
      4,
      4,
      (db, project, anchor, note, author) =>
        captureEvidence(db, project, anchor, note, author),
    ],
  ],
  [
    "evidence-revise",
    [
      "PROJECT ID EXPECTED_REVISION NOTE AUTHOR",
      5,
      5,
      (db, project, id, revision, note, author) =>
        reviseEvidence(db, project, id, integer(revision), note, author),
    ],
  ],
  [
    "evidence-share",
    [
      "PROJECT ID on|off",
      3,
      3,
      (db, project, id, shared) =>
        setRecordSharing(db, "evidence", project, id, sharing(shared)),
    ],
  ],
  [
    "evidence-list",
    [
      "PROJECT [QUERY [OFFSET [LIMIT]]]",
      1,
      4,
      (db, project, query, offset, limit) =>
        listEvidence(db, project, { query, ...page(offset, limit) }),
    ],
  ],
  [
    "evidence-get",
    ["PROJECT ID", 2, 2, (db, project, id) => getEvidence(db, project, id)],
  ],
  [
    "evidence-history",
    [
      "PROJECT ID [OFFSET [LIMIT]]",
      2,
      4,
      (db, project, id, offset, limit) =>
        historyEvidence(db, project, id, page(offset, limit)),
    ],
  ],
  [
    "investigation-create",
    ["PROJECT TITLE OBJECTIVE AUTHOR", 4, 4, createInvestigation],
  ],
  [
    "investigation-hypothesis",
    ["PROJECT INVESTIGATION CLAIM AUTHOR", 4, 4, createHypothesis],
  ],
  [
    "investigation-status",
    [
      "PROJECT INVESTIGATION HYPOTHESIS EXPECTED_REVISION STATUS AUTHOR [NOTE]",
      6,
      7,
      (
        db,
        project,
        investigation,
        hypothesis,
        revision,
        status,
        author,
        note,
      ) =>
        setHypothesisStatus(
          db,
          project,
          investigation,
          hypothesis,
          integer(revision),
          status,
          author,
          note,
        ),
    ],
  ],
  [
    "investigation-link",
    [
      "PROJECT INVESTIGATION HYPOTHESIS EVIDENCE REVISION RELATION AUTHOR",
      7,
      7,
      (
        db,
        project,
        investigation,
        hypothesis,
        evidence,
        revision,
        relation,
        author,
      ) =>
        linkEvidence(
          db,
          project,
          investigation,
          hypothesis,
          evidence,
          integer(revision),
          relation,
          author,
        ),
    ],
  ],
  [
    "investigation-checkpoint",
    ["PROJECT INVESTIGATION LABEL AUTHOR", 4, 4, checkpointInvestigation],
  ],
  [
    "investigation-checkpoint-get",
    ["PROJECT INVESTIGATION CHECKPOINT", 3, 3, getInvestigationCheckpoint],
  ],
  [
    "investigation-history",
    [
      "PROJECT INVESTIGATION HYPOTHESIS [OFFSET [LIMIT]]",
      3,
      5,
      (db, project, investigation, hypothesis, offset, limit) =>
        historyHypothesis(
          db,
          project,
          investigation,
          hypothesis,
          page(offset, limit),
        ),
    ],
  ],
  [
    "investigation-share",
    [
      "PROJECT ID on|off",
      3,
      3,
      (db, project, id, shared) =>
        setRecordSharing(db, "investigation", project, id, sharing(shared)),
    ],
  ],
  [
    "investigation-list",
    [
      "PROJECT [OFFSET [LIMIT]]",
      1,
      3,
      (db, project, offset, limit) =>
        listInvestigations(db, project, page(offset, limit)),
    ],
  ],
  [
    "investigation-report",
    [
      "PROJECT INVESTIGATION [OFFSET [LIMIT]]",
      2,
      4,
      (db, project, id, offset, limit) =>
        investigationReport(db, project, id, page(offset, limit)),
    ],
  ],
]);

export function handleEvidenceAdmin(db, action, args) {
  const command = handlers.get(action);
  if (!command) return undefined;
  const [usage, min, max, apply] = command;
  if (args.length < min || args.length > max)
    throw Error("Usage: ghost-project " + action + " " + usage);
  return apply(db, ...args);
}
