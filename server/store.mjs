import { installHistory } from "./history.mjs";
import { DatabaseSync } from "node:sqlite";
import {
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  fstatSync,
  constants,
} from "node:fs";
import { join, basename } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { isMainThread } from "node:worker_threads";
if (isMainThread) process.umask(0o077);
const dir =
  process.env.GHOST_STORE ||
  join(homedir(), "Library/Application Support/GHOST");
mkdirSync(dir, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(join(dir, "projects.sqlite3"));
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
INSERT OR IGNORE INTO settings VALUES ('enabled',1);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, info TEXT NOT NULL, report TEXT NOT NULL, source BLOB NOT NULL,approved INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS debug_entities(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, category TEXT NOT NULL, owner TEXT,data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS debug_entities_lookup ON debug_entities(project,category,owner);
CREATE TABLE IF NOT EXISTS source_lines(project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, start TEXT NOT NULL,end TEXT NOT NULL,file TEXT,line INTEGER,col INTEGER);
CREATE INDEX IF NOT EXISTS source_lines_lookup ON source_lines(project,start,end);
CREATE TABLE IF NOT EXISTS notes(project TEXT, address TEXT, kind TEXT, text TEXT, PRIMARY KEY(project,address,kind), FOREIGN KEY(project) REFERENCES projects(id) ON DELETE CASCADE);
PRAGMA foreign_keys=ON;`);
if (
  !db
    .prepare("PRAGMA table_info(projects)")
    .all()
    .some((c) => c.name === "approved")
)
  db.exec(
    "ALTER TABLE projects ADD COLUMN approved INTEGER NOT NULL DEFAULT 1",
  );
installHistory(db);
db.exec("COMMIT");
export function approve(
  path,
  mode = "auto",
  slice = "0",
  share = true,
  budget = "32768",
) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let bytes;
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size < 1 || st.size > 32 * 1024 * 1024)
      throw Error("Expected a regular file up to 32 MiB");
    bytes = Buffer.alloc(st.size);
    let pos = 0;
    while (pos < bytes.length) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (!n) throw Error("Input changed");
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  if (!/^[1-9][0-9]*$/.test(budget) || Number(budget) > 65536)
    throw Error("Invalid instruction budget");
  const id = createHash("sha256")
    .update(
      mode +
        "|" +
        slice +
        "|" +
        (budget === "32768" ? "" : "budget=" + budget + "|"),
    )
    .update(bytes)
    .digest("hex");
  if (process.env.GHOST_EXPECT_ID && process.env.GHOST_EXPECT_ID !== id)
    throw Error("The file has changed. Open it again before approving.");
  const cached = db
    .prepare(
      "UPDATE projects SET approved=max(approved,?) WHERE id=? AND json_extract(info,'$.engineRevision')='2.0.0'",
    )
    .run(Number(share), id);
  if (cached.changes) return id;
  const cli = fileURLToPath(new URL("../dist/GhostCLI", import.meta.url));
  const job = spawnSync(cli, ["-", mode, slice, budget], {
    input: bytes,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30000,
  });
  if (job.error || job.status !== 0)
    throw Error("GhostCore could not analyze the input");
  const report = JSON.parse(job.stdout);
  db.prepare(
    "INSERT INTO projects(id,name,info,report,source,approved) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET approved=max(approved,excluded.approved),info=excluded.info,report=excluded.report",
  ).run(
    id,
    basename(path),
    JSON.stringify(report.info),
    job.stdout.toString(),
    bytes,
    Number(share),
  );
  return id;
}
export function listProjects() {
  return db
    .prepare("SELECT id,name FROM projects WHERE approved=1 ORDER BY id")
    .all();
}
let cached;
export function load(id) {
  const p = db
    .prepare("SELECT name FROM projects WHERE approved=1 AND id=?")
    .get(id);
  if (!p) throw Error("Project unavailable or access revoked");
  const revision = db.prepare("PRAGMA data_version").get().data_version;
  if (cached?.id !== id || cached.revision !== revision) {
    const { report } = db
      .prepare("SELECT report FROM projects WHERE approved=1 AND id=?")
      .get(id);
    cached = { id, revision, report: JSON.parse(report) };
  }
  return cached.report;
}
