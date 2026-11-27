import { createHash } from "node:crypto";

export function offline(db) {
  return (
    process.env.GHOST_OFFLINE === "1" ||
    db.prepare("SELECT value FROM settings WHERE key='offline'").get()
      ?.value === 1
  );
}

export function recordRequest(db, tool, args, outcome) {
  const id = (value) => (/^[a-f0-9]{64}$/.test(value ?? "") ? value : null);
  db.prepare(
    "INSERT INTO request_audit(time,tool,project,other,outcome) VALUES (?,?,?,?,?)",
  ).run(
    new Date().toISOString(),
    tool,
    id(args.project),
    id(args.other),
    outcome,
  );
}

export function auditLog(db) {
  return db
    .prepare(
      "SELECT time,tool,project,other,outcome FROM request_audit ORDER BY sequence DESC",
    )
    .all();
}

export function projectIntegrity(db, id) {
  const row = db
    .prepare("SELECT source,source_hash FROM projects WHERE id=?")
    .get(id);
  if (!row) throw Error("Unknown project");
  const sha256 = createHash("sha256").update(row.source).digest("hex");
  return {
    sha256,
    bytes: row.source.byteLength,
    recorded: row.source_hash ?? null,
    status: row.source_hash
      ? sha256 === row.source_hash
        ? "verified"
        : "mismatch"
      : "legacy",
  };
}

// Recheck write authorization inside the same SQLite statement as the edit.
export function writeApprovedNote(db, project, address, kind, text) {
  const { changes } = db.prepare(
    "INSERT INTO notes SELECT id,?,?,? FROM projects WHERE id=? AND approved=1" +
    " AND (SELECT value FROM settings WHERE key='enabled')=1" +
    " AND (SELECT value FROM settings WHERE key='offline')=0" +
    " ON CONFLICT(project,address,kind) DO UPDATE SET text=excluded.text",
  ).run(address, kind, text, project);
  if (!changes) throw Error("Project access revoked or MCP disabled");
}
