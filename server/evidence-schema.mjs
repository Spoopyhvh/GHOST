// Called inside the existing project-registry migration transaction.
export function installEvidence(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS evidence_records (" +
      " project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE," +
      " id TEXT NOT NULL, source_sha256 TEXT NOT NULL, architecture TEXT NOT NULL," +
      " engine_revision TEXT, report_revision INTEGER NOT NULL, anchor TEXT NOT NULL," +
      " observation TEXT NOT NULL, created_at TEXT NOT NULL," +
      " shared INTEGER NOT NULL DEFAULT 0 CHECK(shared IN (0,1)), PRIMARY KEY(project,id)" +
      ");" +
      "CREATE TABLE IF NOT EXISTS evidence_revisions (" +
      " project TEXT NOT NULL, evidence TEXT NOT NULL, revision INTEGER NOT NULL," +
      " note TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL," +
      " PRIMARY KEY(project,evidence,revision)," +
      " FOREIGN KEY(project,evidence) REFERENCES evidence_records(project,id) ON DELETE CASCADE" +
      ");" +
      "CREATE TABLE IF NOT EXISTS investigations (" +
      " project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL," +
      " title TEXT NOT NULL, objective TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL," +
      " shared INTEGER NOT NULL DEFAULT 0 CHECK(shared IN (0,1)), PRIMARY KEY(project,id)" +
      ");" +
      "CREATE TABLE IF NOT EXISTS investigation_hypotheses (" +
      " project TEXT NOT NULL, investigation TEXT NOT NULL, id TEXT NOT NULL," +
      " PRIMARY KEY(project,investigation,id)," +
      " FOREIGN KEY(project,investigation) REFERENCES investigations(project,id) ON DELETE CASCADE" +
      ");" +
      "CREATE TABLE IF NOT EXISTS hypothesis_revisions (" +
      " project TEXT NOT NULL, investigation TEXT NOT NULL, hypothesis TEXT NOT NULL," +
      " revision INTEGER NOT NULL, claim TEXT NOT NULL, status TEXT NOT NULL," +
      " note TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL," +
      " CHECK(status IN ('pending','confirmed','rejected','inconclusive'))," +
      " PRIMARY KEY(project,investigation,hypothesis,revision)," +
      " FOREIGN KEY(project,investigation,hypothesis)" +
      " REFERENCES investigation_hypotheses(project,investigation,id) ON DELETE CASCADE" +
      ");" +
      "CREATE TABLE IF NOT EXISTS investigation_links (" +
      " project TEXT NOT NULL, investigation TEXT NOT NULL, hypothesis TEXT NOT NULL," +
      " evidence TEXT NOT NULL, evidence_revision INTEGER NOT NULL," +
      " relation TEXT NOT NULL CHECK(relation IN ('supports','contradicts'))," +
      " author TEXT NOT NULL, created_at TEXT NOT NULL," +
      " PRIMARY KEY(project,investigation,hypothesis,evidence,evidence_revision,relation)," +
      " FOREIGN KEY(project,investigation,hypothesis)" +
      " REFERENCES investigation_hypotheses(project,investigation,id) ON DELETE CASCADE," +
      " FOREIGN KEY(project,evidence,evidence_revision)" +
      " REFERENCES evidence_revisions(project,evidence,revision) ON DELETE CASCADE" +
      ");" +
      "CREATE TABLE IF NOT EXISTS investigation_checkpoints (" +
      " project TEXT NOT NULL, investigation TEXT NOT NULL, id TEXT NOT NULL," +
      " label TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL, state TEXT NOT NULL," +
      " PRIMARY KEY(project,investigation,id)," +
      " FOREIGN KEY(project,investigation) REFERENCES investigations(project,id) ON DELETE CASCADE" +
      ");" +
      "CREATE INDEX IF NOT EXISTS evidence_recent ON evidence_records(project,created_at,id);" +
      "CREATE INDEX IF NOT EXISTS investigation_recent ON investigations(project,created_at,id);",
  );
}
