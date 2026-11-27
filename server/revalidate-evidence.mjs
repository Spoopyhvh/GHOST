// The primary thread repeats visibility checks after a worker prepares a page.
export function revalidateEvidence(db, name, args, data) {
  const confirm = (table, ids) => {
    if (!ids.length) return;
    const visible = db.prepare(
      "SELECT 1 FROM " + table + " WHERE project=? AND id=? AND shared=1",
    );
    for (const id of new Set(ids)) {
      if (!visible.get(args.project, id))
        throw Error("Record sharing changed before delivery");
    }
  };
  if (name === "get_function_context")
    confirm("evidence_records", data.evidence.items.map((row) => row.id));
  if (name === "list_evidence")
    confirm(
      "evidence_records",
      data.items.map((row) => row.id),
    );
  if (name === "get_evidence" || name === "get_evidence_history")
    confirm("evidence_records", [args.evidenceId]);
  if (name === "list_investigations")
    confirm(
      "investigations",
      data.items.map((row) => row.id),
    );
  if (name === "get_investigation_report") {
    confirm("investigations", [args.investigationId]);
    confirm(
      "evidence_records",
      data.links.items.map((row) => row.evidence),
    );
  }
}
