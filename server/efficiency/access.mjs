// Delivery-time authorization for compound results. A compound tool reports
// every project, evidence record and investigation its result draws on; the
// primary thread re-checks each immediately before delivery, in the same
// synchronous span as the audit write that linearizes against revocation.
export function revalidateAccess(db, access) {
  if (!access) throw Error("Compound result is missing its access record");
  const project = db.prepare("SELECT 1 FROM projects WHERE approved=1 AND id=?");
  for (const id of access.projects ?? [])
    if (!project.get(id)) throw Error("Project access revoked");
  const evidence = db.prepare(
    "SELECT 1 FROM evidence_records e JOIN projects p ON p.id=e.project WHERE p.approved=1 AND e.project=? AND e.id=? AND e.shared=1",
  );
  for (const [p, id] of access.evidence ?? [])
    if (!evidence.get(p, id)) throw Error("Record sharing changed before delivery");
  const investigation = db.prepare(
    "SELECT 1 FROM investigations i JOIN projects p ON p.id=i.project WHERE p.approved=1 AND i.project=? AND i.id=? AND i.shared=1",
  );
  for (const [p, id] of access.investigations ?? [])
    if (!investigation.get(p, id)) throw Error("Record sharing changed before delivery");
}
