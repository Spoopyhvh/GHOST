import { maxNativeInputBytes } from "./input-limits.mjs";
import { installGrantReview } from "./grant-review.mjs";
import { installKnowledge } from "./knowledge.mjs";
import { installEvidence } from "./evidence.mjs";
import { installAtlas } from "./atlas.mjs";
import { installHistory } from "./history.mjs";
import { installVisibilityRevision } from "./privacy.mjs";
import { installEfficiency } from "./efficiency/stats.mjs";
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
import { boundaryRevision, outdated } from "./engine-revision.mjs";
import { fileURLToPath } from "node:url";

import { isMainThread } from "node:worker_threads";
if (isMainThread) process.umask(0o077);
const dir =
  process.env.GHOST_STORE ||
  join(homedir(), "Library/Application Support/GHOST");
mkdirSync(dir, { recursive: true, mode: 0o700 });
export const storeDir = dir;
export const db = new DatabaseSync(join(dir, "projects.sqlite3"));
db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
INSERT OR IGNORE INTO settings VALUES ('enabled',1);
INSERT OR IGNORE INTO settings VALUES ('offline',0);
CREATE TABLE IF NOT EXISTS request_audit(sequence INTEGER PRIMARY KEY,time TEXT NOT NULL,tool TEXT NOT NULL,project TEXT,other TEXT,outcome TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS request_audit_limit AFTER INSERT ON request_audit BEGIN
  DELETE FROM request_audit WHERE sequence <= NEW.sequence - 2048;
END;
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
    "ALTER TABLE projects ADD COLUMN approved INTEGER NOT NULL DEFAULT 0",
  );
if (
  !db
    .prepare("PRAGMA table_info(projects)")
    .all()
    .some((column) => column.name === "source_hash")
)
  db.exec("ALTER TABLE projects ADD COLUMN source_hash TEXT");
if (
  !db
    .prepare("PRAGMA table_info(projects)")
    .all()
    .some((column) => column.name === "report_revision")
)
  db.exec(
    "ALTER TABLE projects ADD COLUMN report_revision INTEGER NOT NULL DEFAULT 0",
  );
installHistory(db);
installEvidence(db);
installVisibilityRevision(db);
installGrantReview(db);
installAtlas(db);
installKnowledge(db);
installEfficiency(db);
db.exec("COMMIT");
export function approve(
  path,
  mode = "auto",
  slice = "0",
  share = true,
  budget = "32768",
) {
  if (mode === "auto" && path.toLowerCase().endsWith(".jar")) mode = "jar";
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let bytes;
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size < 1 || st.size > maxNativeInputBytes)
      throw Error("Expected a regular file up to 128 MiB");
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
  return capture(bytes, basename(path), mode, slice, share, budget, process.env.GHOST_EXPECT_ID);
}
// Analyzes the saved bytes of a project again with the installed engine. The
// project keeps its identity, name, annotations and sharing.
export function reanalyze(id) {
  const row = db.prepare("SELECT name,report,source FROM projects WHERE id=?").get(id);
  if (!row) throw Error("Unknown project");
  const report = JSON.parse(row.report), { info } = report;
  if (!outdated(report)) return id;
  const slice = info?.captureSlice ?? info?.sliceIndex, budget = info?.instructionBudget;
  if (typeof info?.analysisMode !== "string" || slice === undefined || budget === undefined)
    throw Error("This project does not record how it was analyzed. Open and save the original file again.");
  return capture(Buffer.from(row.source), row.name, info.analysisMode, String(slice), false, String(budget), id);
}
function capture(bytes, name, mode, slice, share, budget, expected) {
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
  const sourceHash = createHash("sha256").update(bytes).digest("hex");
  const revision = "10.0-titan.2";
  if (expected && expected !== id)
    throw Error("The file has changed. Open it again before approving.");
  const cached = db
    .prepare(
      "SELECT approved FROM projects WHERE id=? AND source_hash=? AND source=?" +
        " AND CASE WHEN json_valid(info) THEN json_extract(info,'$.engineRevision') END=?" +
        " AND CASE WHEN json_valid(info) THEN json_extract(info,'$.bufferFunctionRevision') END=9" +
        " AND CASE WHEN json_valid(info) THEN json_extract(info,'$.triageRevision') END=2" +
        " AND CASE WHEN json_valid(report) THEN json_extract(report,'$.boundaryRevision') END=?",
    )
    .get(id, sourceHash, bytes, revision, boundaryRevision);
  if (cached) {
    if (share && !cached.approved)
      db.prepare(
        "UPDATE projects SET approved=1 WHERE id=? AND approved=0",
      ).run(id);
    return id;
  }
  const cli = fileURLToPath(new URL("../dist/GhostCLI", import.meta.url));
  const job = spawnSync(cli, ["-", mode, slice, budget], {
    input: bytes,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30000,
  });
  if (job.error || job.status !== 0) {
    let detail;
    try {
      detail = JSON.parse(job.stdout).error;
    } catch {}
    throw Error(detail || "GhostCore could not analyze the input");
  }
  const report = JSON.parse(job.stdout);
  // Older identities used the caller's exact slice spelling. Retain it for
  // uncommon but valid padded indices when binding proof replay to that ID.
  let serialized = job.stdout.toString();
  if (report.info.sliceIndex !== undefined && String(report.info.sliceIndex) !== slice) {
    report.info.captureSlice = slice;
    serialized = JSON.stringify(report);
  }
  db.prepare(
    "INSERT INTO projects(id,name,info,report,source,approved,source_hash) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET approved=max(approved,excluded.approved),info=excluded.info,report=excluded.report,source=excluded.source,source_hash=excluded.source_hash,report_revision=projects.report_revision+1",
  ).run(
    id,
    name,
    JSON.stringify(report.info),
    serialized,
    bytes,
    Number(share),
    sourceHash,
  );
  return id;
}
export function listProjects() {
  return db
    .prepare("SELECT id,name FROM projects WHERE approved=1 ORDER BY id")
    .all();
}
// Parsed reports, most recently used last. Compound comparisons load two
// snapshots per request, so a single entry would reparse on every call. The
// approval check runs on every load, including when the parse is reused.
const parsed = new Map();
// Bounded by serialized size (parsed objects are several times larger): small
// reports keep up to three entries, large ones keep one, as in 9.1.
const maxParsed = 3;
const maxParsedBytes = 48 * 1024 * 1024;
export function load(id) {
  const row = db
    .prepare("SELECT report_revision FROM projects WHERE approved=1 AND id=?")
    .get(id);
  if (!row) throw Error("Project unavailable or access revoked");
  let entry = parsed.get(id);
  if (entry?.revision !== row.report_revision) {
    const current = db
      .prepare(
        "SELECT report, report_revision FROM projects WHERE approved=1 AND id=?",
      )
      .get(id);
    if (!current) throw Error("Project unavailable or access revoked");
    entry = {
      revision: current.report_revision,
      bytes: current.report.length,
      report: JSON.parse(current.report),
    };
  }
  parsed.delete(id);
  parsed.set(id, entry);
  let total = 0;
  for (const e of parsed.values()) total += e.bytes;
  while (parsed.size > 1 && (parsed.size > maxParsed || total > maxParsedBytes)) {
    const [oldest, e] = parsed.entries().next().value;
    parsed.delete(oldest);
    total -= e.bytes;
  }
  return entry.report;
}
