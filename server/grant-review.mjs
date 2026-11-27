// The historical affirmative bit carries no provenance. Preserve its
// presence in the review inventory and clear effective access in the same
// transaction. This also gates an older server opened on the migrated store.
export function installGrantReview(db) {
  if (db.prepare("SELECT 1 FROM settings WHERE key='legacy-review-default-deny'").get())
    return;
  const hadInventory = db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='legacy_grant_review'",
  ).get();
  if (!hadInventory)
    db.exec(`
      CREATE TABLE legacy_grant_review(
        project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('held','unreviewed'))
      );
      CREATE TABLE legacy_grant_decisions(
        sequence INTEGER PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        previous_state TEXT NOT NULL, decision TEXT NOT NULL,
        decided_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      INSERT INTO legacy_grant_review SELECT id,'unreviewed' FROM projects WHERE approved=1;
    `);
  db.exec(`
    DROP TRIGGER IF EXISTS legacy_hold_blocks_grant;
    DROP TRIGGER IF EXISTS legacy_revoke_resolves_review;
    UPDATE projects SET approved=0 WHERE approved=1 AND id IN (SELECT project FROM legacy_grant_review);
    CREATE TRIGGER legacy_hold_blocks_grant BEFORE UPDATE OF approved ON projects
      WHEN NEW.approved=1 AND EXISTS(SELECT 1 FROM legacy_grant_review WHERE project=NEW.id)
      BEGIN SELECT RAISE(ABORT,'Legacy grant access is held for explicit local review.'); END;
    CREATE TRIGGER legacy_revoke_resolves_review AFTER UPDATE OF approved ON projects
      WHEN NEW.approved=0 AND OLD.approved=0 AND OLD.report_revision=NEW.report_revision
        AND EXISTS(SELECT 1 FROM legacy_grant_review WHERE project=NEW.id)
      BEGIN
        INSERT INTO legacy_grant_decisions(project,previous_state,decision)
          SELECT project,state,'revoke' FROM legacy_grant_review WHERE project=NEW.id;
        DELETE FROM legacy_grant_review WHERE project=NEW.id;
      END;
    INSERT INTO settings VALUES('legacy-review-default-deny',1);
  `);
}

function transaction(db, write, work) {
  db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function listGrantReview(db, args) {
  const [rawOffset = "0", rawLimit = "32"] = args;
  const offset = Number(rawOffset),
    limit = Number(rawLimit);
  if (
    args.length > 2 ||
    ![rawOffset, rawLimit].every((v) => /^(0|[1-9][0-9]*)$/.test(v)) ||
    !Number.isSafeInteger(offset) ||
    limit < 1 ||
    limit > 128
  )
    throw Error(
      "Invalid grant review page. Use a nonnegative offset and a limit of 1–128.",
    );
  return transaction(db, false, () => {
    const { unreviewed, held } = db
      .prepare(
        "SELECT count(*) FILTER(WHERE state='unreviewed') AS unreviewed," +
          " count(*) FILTER(WHERE state='held') AS held FROM legacy_grant_review",
      )
      .get();
    const rows = db
      .prepare(
        "SELECT p.id,p.name,q.state,p.approved FROM legacy_grant_review q" +
          " JOIN projects p ON p.id=q.project ORDER BY p.id LIMIT ? OFFSET ?",
      )
      .all(limit, offset);
    const total = unreviewed + held;
    return {
      items: rows.map((row) => ({ ...row, approved: row.approved === 1 })),
      total,
      next: offset + rows.length < total ? offset + rows.length : null,
      unreviewed,
      held,
    };
  });
}

const journal =
  "INSERT INTO legacy_grant_decisions(project,previous_state,decision) ";
export function decideGrant(db, id, expected, decision) {
  if (
    !["unreviewed", "held"].includes(expected) ||
    !["hold", "keep", "revoke"].includes(decision) ||
    (expected === "held" && decision === "hold")
  )
    throw Error("Invalid legacy grant review decision");
  return transaction(db, true, () => {
    const row = db
      .prepare(
        "SELECT p.approved,q.state FROM projects p JOIN legacy_grant_review q" +
          " ON q.project=p.id WHERE p.id=?",
      )
      .get(id);
    if (
      row?.state !== expected ||
      row.approved !== 0
    )
      throw Error(
        "Legacy grant review changed or is unavailable. Refresh the list.",
      );
    db.prepare(journal + "VALUES(?,?,?)").run(id, expected, decision);
    if (decision === "hold")
      db.prepare(
        "UPDATE legacy_grant_review SET state='held' WHERE project=?",
      ).run(id);
    else db.prepare("DELETE FROM legacy_grant_review WHERE project=?").run(id);
    const approved = decision === "keep";
    if (approved)
      db.prepare("UPDATE projects SET approved=1 WHERE id=?").run(id);
    return { id, decision, approved };
  });
}

export function holdAllGrants(db) {
  return transaction(db, true, () => {
    db.prepare(
      journal +
        "SELECT project,state,'hold' FROM legacy_grant_review WHERE state='unreviewed'",
    ).run();
    const { changes: held } = db
      .prepare(
        "UPDATE legacy_grant_review SET state='held' WHERE state='unreviewed'",
      )
      .run();
    return { held };
  });
}

export function revokeProject(db, id) {
  return transaction(db, true, () => {
    db.prepare(
      journal +
        "SELECT project,state,'revoke' FROM legacy_grant_review WHERE project=?",
    ).run(id);
    db.prepare("DELETE FROM legacy_grant_review WHERE project=?").run(id);
    return db.prepare("UPDATE projects SET approved=0 WHERE id=?").run(id)
      .changes;
  });
}
