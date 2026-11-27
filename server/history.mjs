// The triggers participate in the mutating statement's SQLite transaction.
export function installHistory(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS note_history(seq INTEGER PRIMARY KEY,project TEXT NOT NULL,address TEXT NOT NULL,kind TEXT NOT NULL,prior TEXT,value TEXT NOT NULL,undone INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS history_project ON note_history(project,undone,seq);",
  );
  for (const [event, prior, test] of [
    ["INSERT", "NULL", "1"],
    ["UPDATE", "OLD.text", "OLD.text IS NOT NEW.text"],
  ]) {
    db.exec(
      "CREATE TRIGGER IF NOT EXISTS history_" +
        event +
        " AFTER " +
        event +
        " ON notes WHEN " +
        test +
        " AND NOT EXISTS(SELECT 1 FROM settings WHERE key='history-replay' AND value=1) BEGIN " +
        "DELETE FROM note_history WHERE project=NEW.project AND undone=1; " +
        "INSERT INTO note_history(project,address,kind,prior,value) VALUES(NEW.project,NEW.address,NEW.kind," +
        prior +
        ",NEW.text); " +
        "DELETE FROM note_history WHERE project=NEW.project AND seq <= (SELECT seq FROM note_history WHERE project=NEW.project ORDER BY seq DESC LIMIT 1 OFFSET 256); END;",
    );
  }
}
export function replay(db, id, redo) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        "SELECT * FROM note_history WHERE project=? AND undone=? ORDER BY seq " +
          (redo ? "ASC" : "DESC") +
          " LIMIT 1",
      )
      .get(id, Number(redo));
    if (!row)
      throw Error(redo ? "No annotation to redo" : "No annotation to undo");
    const current =
      db
        .prepare(
          "SELECT text FROM notes WHERE project=? AND address=? AND kind=?",
        )
        .get(id, row.address, row.kind)?.text ?? null;
    if (current !== (redo ? row.prior : row.value))
      throw Error("Annotation changed since this edit");
    db.prepare(
      "INSERT OR REPLACE INTO settings(key,value) VALUES('history-replay',1)",
    ).run();
    const value = redo ? row.value : row.prior;
    if (value === null)
      db.prepare(
        "DELETE FROM notes WHERE project=? AND address=? AND kind=?",
      ).run(id, row.address, row.kind);
    else
      db.prepare(
        "INSERT INTO notes VALUES (?,?,?,?) ON CONFLICT(project,address,kind) DO UPDATE SET text=excluded.text",
      ).run(id, row.address, row.kind, value);
    db.prepare("UPDATE note_history SET undone=? WHERE seq=?").run(
      Number(!redo),
      row.seq,
    );
    db.exec("DELETE FROM settings WHERE key='history-replay'; COMMIT");
    return { address: row.address, kind: row.kind };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
