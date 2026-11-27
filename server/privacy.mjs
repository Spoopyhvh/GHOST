import { createHash } from "node:crypto";

export function offline(db) {
  return (
    process.env.GHOST_OFFLINE === "1" ||
    db.prepare("SELECT value FROM settings WHERE key='offline'").get()
      ?.value === 1
  );
}

// A worker can return counts or relationships derived from rows outside its page.
// A monotonic revision also detects a withdrawal followed by a fresh grant.
export function installVisibilityRevision(db) {
  const advance = "UPDATE settings SET value=value+1 WHERE key='visibility-revision';";
  db.exec("INSERT OR IGNORE INTO settings VALUES('visibility-revision',0)");
  for (const [table, flag] of [
    ["projects", "approved"],
    ["evidence_records", "shared"],
    ["investigations", "shared"],
  ]) {
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS visibility_revoke_${table}
        AFTER UPDATE OF ${flag} ON ${table} WHEN OLD.${flag}=1 AND NEW.${flag} IS NOT 1
        BEGIN ${advance} END;
       CREATE TRIGGER IF NOT EXISTS visibility_delete_${table}
        AFTER DELETE ON ${table} WHEN OLD.${flag}=1 BEGIN ${advance} END;`,
    );
  }
  db.exec(
    `CREATE TRIGGER IF NOT EXISTS visibility_disable
       AFTER UPDATE OF value ON settings WHEN OLD.value IS NOT NEW.value AND
       ((OLD.key='enabled' AND NEW.value<>1) OR (OLD.key='offline' AND NEW.value<>0))
       BEGIN ${advance} END;`,
  );
}

export function accessRevision(db) {
  const row = db.prepare(
    "SELECT (SELECT value FROM settings WHERE key='offline') AS offline," +
    " (SELECT value FROM settings WHERE key='enabled') AS enabled," +
    " (SELECT value FROM settings WHERE key='visibility-revision') AS revision",
  ).get();
  if (process.env.GHOST_OFFLINE === "1" || row.offline !== 0)
    throw Error("MCP disabled by the private offline setting");
  if (row.enabled !== 1 || !Number.isSafeInteger(row.revision))
    throw Error("MCP access disabled locally");
  return row.revision;
}

export function recordRequest(db, tool, args, outcome, revision) {
  const id = (value) => (/^[a-f0-9]{64}$/.test(value ?? "") ? value : null);
  const fields = [new Date().toISOString(), tool, id(args.project), id(args.other), outcome];
  const insert = "INSERT INTO request_audit(time,tool,project,other,outcome) ";
  if (outcome !== "ok") {
    db.prepare(insert + "VALUES(?,?,?,?,?)").run(...fields);
    return;
  }
  // Linearize successful delivery with an authorized audit write. External
  // SQLite clients can commit a revocation while the event loop serializes JSON.
  if (!Number.isSafeInteger(revision) || process.env.GHOST_OFFLINE === "1")
    throw Error("MCP access unavailable");
  const saved = db.prepare(insert + "SELECT ?,?,?,?,? WHERE" +
    " (SELECT value FROM settings WHERE key='visibility-revision')=?" +
    " AND (SELECT value FROM settings WHERE key='enabled')=1" +
    " AND (SELECT value FROM settings WHERE key='offline')=0").run(...fields, revision);
  if (!saved.changes) throw Error("MCP access or record sharing changed before delivery");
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
