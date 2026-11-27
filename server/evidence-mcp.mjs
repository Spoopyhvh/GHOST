import {
  getEvidence,
  historyEvidence,
  investigationReport,
  listEvidence,
  listInvestigations,
  recordId,
} from "./evidence.mjs";

// GhostMCP supplies the project, offline, revocation, timeout and audit checks.
// These queries also enforce each record's explicit sharing flag.
export function registerEvidenceTools(tool, { db, project, z }) {
  const id = z.string().regex(recordId);
  const page = {
    offset: z.int().min(0).max(1_000_000).default(0),
    limit: z.int().min(1).max(128).default(32),
  };
  tool(
    "list_evidence",
    "Page shared evidence and search its current annotations by literal substring.",
    { project, ...page, query: z.string().max(128).default("") },
    (a) => listEvidence(db, a.project, { ...a, sharedOnly: true }),
  );
  tool(
    "get_evidence",
    "Read a shared observation and its separately attributed current annotation.",
    { project, evidenceId: id },
    (a) => getEvidence(db, a.project, a.evidenceId, true),
  );
  tool(
    "get_evidence_history",
    "Page the local revision history of a currently shared evidence record.",
    { project, evidenceId: id, ...page },
    (a) =>
      historyEvidence(db, a.project, a.evidenceId, { ...a, sharedOnly: true }),
  );
  tool(
    "list_investigations",
    "Page investigations explicitly shared from the selected project.",
    { project, ...page },
    (a) => listInvestigations(db, a.project, { ...a, sharedOnly: true }),
  );
  tool(
    "get_investigation_report",
    "Read a shared investigation with attributed hypotheses, visible evidence links, checkpoint headers, and progress.",
    { project, investigationId: id, ...page },
    (a) =>
      investigationReport(db, a.project, a.investigationId, {
        ...a,
        sharedOnly: true,
      }),
  );
}

export function evidenceOutputSchemas(z) {
  const id = z.string().regex(recordId);
  const date = z.string();
  const sha = z.string().regex(/^[a-f0-9]{64}$/);
  const status = z.enum(["pending", "confirmed", "rejected", "inconclusive"]);
  const page = (items) =>
    z.strictObject({
      items: z.array(items),
      total: z.int().nonnegative(),
      next: z.int().nullable(),
    });
  const attribution = z.literal("Local operator label");
  const hypothesis = z.strictObject({
    id,
    revision: z.int().positive(),
    claim: z.string(),
    status,
    note: z.string(),
    author: z.string(),
    createdAt: date,
    verification: z.literal("analyst status"),
    attribution,
  });
  const record = z.strictObject({
    id,
    project: sha,
    sourceSha256: sha,
    architecture: z.string(),
    engineRevision: z.string().nullable(),
    reportRevision: z.int(),
    anchor: z.string(),
    capturedAt: date,
    shared: z.boolean(),
    observation: z.looseObject({
      anchor: z.string(),
      kind: z.enum(["native-instruction", "lua-syntax"]),
      confidence: z.enum(["decoded", "parsed"]),
      decoder: z.string().nullable(),
      location: z.looseObject({}),
      operation: z.looseObject({}),
    }),
    revision: z.int().positive(),
    note: z.string(),
    author: z.string(),
    revisedAt: date,
    noteProvenance: z.strictObject({
      classification: z.literal("unverified annotation"),
      attribution,
    }),
  });
  const investigation = z.strictObject({
    id,
    project: sha,
    title: z.string(),
    objective: z.string(),
    author: z.string(),
    createdAt: date,
    shared: z.boolean(),
    attribution,
  });
  const link = z.strictObject({
    hypothesis: id,
    evidence: id,
    evidenceRevision: z.int().positive(),
    relation: z.enum(["supports", "contradicts"]),
    author: z.string(),
    createdAt: date,
  });
  const checkpoint = z.strictObject({
    id,
    label: z.string(),
    author: z.string(),
    createdAt: date,
  });
  return {
    list_evidence: page(record),
    get_evidence: record,
    get_evidence_history: page(
      z.strictObject({
        revision: z.int().positive(),
        note: z.string(),
        author: z.string(),
        createdAt: date,
      }),
    ).extend({ evidenceId: id, provenance: z.string() }),
    list_investigations: page(investigation),
    get_investigation_report: z.strictObject({
      investigation,
      hypotheses: page(hypothesis),
      links: page(link),
      checkpoints: page(checkpoint),
      progress: z.strictObject({
        pending: z.int(),
        confirmed: z.int(),
        rejected: z.int(),
        inconclusive: z.int(),
      }),
      competingEvidence: z.array(id),
      provenance: z.string(),
    }),
  };
}
