// GHOST 9.2 persistent content-addressed analysis cache.
//
// Keys are SHA-256 digests over every input that can change a result: project
// identity, original source hash, report revision, native engine revision,
// GhostMCP cache schema, request configuration, annotation digest and the
// identities of any dependency projects. Values carry their own SHA-256 and
// are verified on every read; a mismatch discards the row and recomputes.
//
// The cache sits below authorization. A hit is returned to the MCP wrapper,
// which checks project approval, record sharing and the visibility revision
// exactly as for a fresh computation. Formal proof results and errors are
// never cached, and evidence or investigation content is never stored.
import { DatabaseSync } from "node:sqlite";
import { existsSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { canonical, cacheSchema, serverVersion, sha256 } from "./common.mjs";

const memoryEntries = 64;
const memoryBytes = 32 * 1024 * 1024;
const maxValueBytes = 8 * 1024 * 1024;
export const defaultLimitMiB = 256;

let handle = null;
let handlePath = null;
const memory = new Map(); // key -> { value, bytes }
let memoryTotal = 0;
export const counters = { hits: 0, misses: 0, memoryHits: 0, stores: 0, evictions: 0, corrupt: 0, skipped: 0 };

function open(dir) {
  const path = join(dir, "analysis-cache.sqlite3");
  if (handle && handlePath === path) return handle;
  const init = (db) => {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY, kind TEXT NOT NULL, project TEXT NOT NULL,
        bytes INTEGER NOT NULL, digest TEXT NOT NULL, value TEXT NOT NULL, created INTEGER NOT NULL,
        accessed INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS entries_lru ON entries(accessed);
      CREATE INDEX IF NOT EXISTS entries_project ON entries(project);
      CREATE TABLE IF NOT EXISTS stats(name TEXT PRIMARY KEY, value INTEGER NOT NULL);`);
    const ok = db.prepare("PRAGMA quick_check").get();
    if (Object.values(ok ?? {})[0] !== "ok") throw Error("cache integrity check failed");
    return db;
  };
  try {
    handle = init(new DatabaseSync(path));
  } catch {
    // The cache holds only derived data. A damaged file is replaced, never repaired.
    counters.corrupt++;
    try { handle?.close(); } catch {}
    for (const suffix of ["", "-wal", "-shm"]) {
      try { if (existsSync(path + suffix)) unlinkSync(path + suffix); } catch {}
    }
    handle = init(new DatabaseSync(path));
  }
  handlePath = path;
  return handle;
}

export function cacheKey(parts) {
  return sha256(canonical({ schema: cacheSchema, server: serverVersion, ...parts }));
}

function bump(db, name, by = 1) {
  db.prepare("INSERT INTO stats VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=value+excluded.value").run(name, by);
}

function remember(key, value, bytes) {
  if (bytes > memoryBytes / 4) return;
  if (memory.has(key)) memoryTotal -= memory.get(key).bytes;
  memory.delete(key);
  memory.set(key, { value, bytes });
  memoryTotal += bytes;
  while (memory.size > memoryEntries || memoryTotal > memoryBytes) {
    const [oldest, entry] = memory.entries().next().value;
    memory.delete(oldest);
    memoryTotal -= entry.bytes;
  }
}

// Returns { value, hit } where value is a deep copy owned by the caller.
export function cached({ dir, key, kind, project, limitMiB = defaultLimitMiB, enabled = true, meta }, compute) {
  if (!enabled || !dir) {
    counters.skipped++;
    if (meta) meta.cacheSkipped = (meta.cacheSkipped ?? 0) + 1;
    return { value: compute(), hit: false };
  }
  const local = memory.get(key);
  if (local) {
    memory.delete(key);
    memory.set(key, local);
    counters.hits++;
    counters.memoryHits++;
    if (meta) meta.cacheHits = (meta.cacheHits ?? 0) + 1;
    return { value: structuredClone(local.value), hit: true };
  }
  let db;
  try { db = open(dir); } catch { db = null; }
  if (db) {
    try {
      const row = db.prepare("SELECT value,digest FROM entries WHERE key=?").get(key);
      if (row) {
        if (sha256(row.value) === row.digest) {
          const value = JSON.parse(row.value);
          db.prepare("UPDATE entries SET accessed=?, hits=hits+1 WHERE key=?").run(Date.now(), key);
          bump(db, "hits");
          counters.hits++;
          if (meta) meta.cacheHits = (meta.cacheHits ?? 0) + 1;
          remember(key, value, row.value.length);
          return { value: structuredClone(value), hit: true };
        }
        db.prepare("DELETE FROM entries WHERE key=?").run(key);
        bump(db, "corrupt");
        counters.corrupt++;
      }
    } catch {
      counters.corrupt++;
    }
  }
  counters.misses++;
  if (meta) meta.cacheMisses = (meta.cacheMisses ?? 0) + 1;
  const value = compute();
  const text = JSON.stringify(value);
  if (db && text.length <= maxValueBytes) {
    try {
      db.exec("BEGIN IMMEDIATE");
      const now = Date.now();
      db.prepare(
        "INSERT INTO entries(key,kind,project,bytes,digest,value,created,accessed) VALUES(?,?,?,?,?,?,?,?)" +
          " ON CONFLICT(key) DO UPDATE SET value=excluded.value,digest=excluded.digest,bytes=excluded.bytes,accessed=excluded.accessed",
      ).run(key, kind, project ?? "", text.length, sha256(text), text, now, now);
      bump(db, "misses");
      bump(db, "stores");
      counters.stores++;
      evict(db, limitMiB);
      db.exec("COMMIT");
    } catch {
      try { if (db.isTransaction) db.exec("ROLLBACK"); } catch {}
    }
  }
  remember(key, value, text.length);
  return { value: structuredClone(value), hit: false };
}

function evict(db, limitMiB) {
  const limit = Math.max(1, limitMiB) * 1024 * 1024;
  let total = db.prepare("SELECT coalesce(sum(bytes),0) AS n FROM entries").get().n;
  if (total <= limit) return;
  const rows = db.prepare("SELECT key,bytes FROM entries ORDER BY accessed ASC").iterate();
  const drop = db.prepare("DELETE FROM entries WHERE key=?");
  let evicted = 0;
  for (const row of rows) {
    if (total <= limit * 0.9) break;
    drop.run(row.key);
    total -= row.bytes;
    evicted++;
  }
  if (evicted) {
    bump(db, "evictions", evicted);
    counters.evictions += evicted;
  }
}

export function cacheStats(dir) {
  const db = open(dir);
  const totals = db.prepare("SELECT count(*) AS entries, coalesce(sum(bytes),0) AS bytes FROM entries").get();
  const kinds = db.prepare("SELECT kind, count(*) AS entries, sum(bytes) AS bytes FROM entries GROUP BY kind ORDER BY kind").all();
  const stats = Object.fromEntries(db.prepare("SELECT name,value FROM stats").all().map((r) => [r.name, r.value]));
  let fileBytes = 0;
  for (const suffix of ["", "-wal"]) {
    try { fileBytes += statSync(join(dir, "analysis-cache.sqlite3" + suffix)).size; } catch {}
  }
  return { entries: totals.entries, valueBytes: totals.bytes, fileBytes, kinds: kinds.map((k) => ({ ...k })),
    cumulative: { hits: stats.hits ?? 0, misses: stats.misses ?? 0, stores: stats.stores ?? 0,
      evictions: stats.evictions ?? 0, corrupt: stats.corrupt ?? 0 } };
}

export function clearCache(dir, project = null) {
  const db = open(dir);
  const removed = project
    ? db.prepare("DELETE FROM entries WHERE project=?").run(project).changes
    : db.prepare("DELETE FROM entries").run().changes;
  if (!project) db.exec("DELETE FROM stats");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
  memory.clear();
  memoryTotal = 0;
  return { removed };
}

export function dropMemory() {
  memory.clear();
  memoryTotal = 0;
}
