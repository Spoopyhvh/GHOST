// GHOST 9.2 efficiency statistics. Every value recorded here is measured
// locally by GhostMCP (bytes, durations, cache events, worker concurrency,
// resident memory). Token figures are estimates derived from bytes and are
// labeled as such; GHOST never records or invents model token usage.
import { randomUUID } from "node:crypto";
import { estimateTokens } from "./common.mjs";

export const sessionId = randomUUID();
const maxRows = 20000;

export function installEfficiency(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_efficiency(sequence INTEGER PRIMARY KEY, session TEXT NOT NULL,
      time TEXT NOT NULL, tool TEXT NOT NULL, kind TEXT NOT NULL, profile TEXT NOT NULL, detail TEXT,
      outcome TEXT NOT NULL, bytes INTEGER NOT NULL, budget INTEGER, cache_hits INTEGER NOT NULL DEFAULT 0,
      cache_misses INTEGER NOT NULL DEFAULT 0, deduplicated INTEGER NOT NULL DEFAULT 0, local_ms REAL NOT NULL,
      workers_busy INTEGER, queued INTEGER, rss INTEGER);
    CREATE INDEX IF NOT EXISTS mcp_efficiency_session ON mcp_efficiency(session, sequence);
    CREATE TRIGGER IF NOT EXISTS mcp_efficiency_limit AFTER INSERT ON mcp_efficiency BEGIN
      DELETE FROM mcp_efficiency WHERE sequence <= NEW.sequence - ${maxRows};
    END;
    CREATE TABLE IF NOT EXISTS mcp_sessions(session TEXT PRIMARY KEY, client TEXT, client_version TEXT,
      profile TEXT NOT NULL, profile_source TEXT, transport TEXT NOT NULL, pid INTEGER NOT NULL,
      started TEXT NOT NULL, last_seen TEXT NOT NULL, peak_rss INTEGER NOT NULL DEFAULT 0, ended TEXT);
    INSERT OR IGNORE INTO settings VALUES('mcp-profile', 2);
    INSERT OR IGNORE INTO settings VALUES('response-detail', 0);
    INSERT OR IGNORE INTO settings VALUES('cache-limit-mib', 256);
    INSERT OR IGNORE INTO settings VALUES('cache-enabled', 1);`);
}

export function openSession(db, { profile, source, transport }) {
  const now = new Date().toISOString();
  db.prepare("INSERT OR REPLACE INTO mcp_sessions(session,profile,profile_source,transport,pid,started,last_seen) VALUES(?,?,?,?,?,?,?)")
    .run(sessionId, profile, source, transport, process.pid, now, now);
  const end = () => {
    try { db.prepare("UPDATE mcp_sessions SET ended=? WHERE session=?").run(new Date().toISOString(), sessionId); } catch {}
  };
  process.once("exit", end);
}

export function recordEfficiency(db, row) {
  try {
    const rss = process.memoryUsage.rss();
    db.prepare(`INSERT INTO mcp_efficiency(session,time,tool,kind,profile,detail,outcome,bytes,budget,cache_hits,
        cache_misses,deduplicated,local_ms,workers_busy,queued,rss) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(sessionId, new Date().toISOString(), row.tool, row.kind, row.profile, row.detail ?? null, row.outcome,
        row.bytes, row.budget ?? null, row.cacheHits ?? 0, row.cacheMisses ?? 0, row.deduplicated ?? 0,
        Math.round(row.localMs * 100) / 100, row.workersBusy ?? null, row.queued ?? null, rss);
    db.prepare("UPDATE mcp_sessions SET last_seen=?, peak_rss=max(peak_rss,?), client=coalesce(?,client)," +
      " client_version=coalesce(?,client_version) WHERE session=?")
      .run(new Date().toISOString(), rss, row.client ?? null, row.clientVersion ?? null, sessionId);
  } catch {
    // Statistics never affect request delivery.
  }
}

function summarize(rows) {
  const s = { requests: 0, compound: 0, legacy: 0, rejected: 0, bytes: 0, cacheHits: 0, cacheMisses: 0,
    deduplicated: 0, localMs: 0, budgetUse: null, peakRss: 0, peakWorkers: 0, peakQueue: 0 };
  let used = 0, budgeted = 0;
  for (const r of rows) {
    s.requests += r.n;
    s[r.kind === "compound" ? "compound" : "legacy"] += r.n;
    s.rejected += r.rejected;
    s.bytes += r.bytes;
    s.cacheHits += r.hits;
    s.cacheMisses += r.misses;
    s.deduplicated += r.dedup;
    s.localMs += r.ms;
    s.peakRss = Math.max(s.peakRss, r.rss ?? 0);
    s.peakWorkers = Math.max(s.peakWorkers, r.busy ?? 0);
    s.peakQueue = Math.max(s.peakQueue, r.queued ?? 0);
    used += r.budgetBytes;
    budgeted += r.budgetTotal;
  }
  s.estimatedTokens = estimateTokens(s.bytes);
  s.budgetUse = budgeted ? Math.round((used / budgeted) * 1000) / 10 : null;
  s.localMs = Math.round(s.localMs);
  return s;
}

const aggregate = `SELECT kind, count(*) AS n, sum(outcome<>'ok') AS rejected, coalesce(sum(bytes),0) AS bytes,
  coalesce(sum(cache_hits),0) AS hits, coalesce(sum(cache_misses),0) AS misses, coalesce(sum(deduplicated),0) AS dedup,
  coalesce(sum(local_ms),0) AS ms, max(rss) AS rss, max(workers_busy) AS busy, max(queued) AS queued,
  coalesce(sum(CASE WHEN budget IS NOT NULL THEN bytes END),0) AS budgetBytes, coalesce(sum(budget),0) AS budgetTotal
  FROM mcp_efficiency`;

export function efficiencyReport(db, session = null) {
  const settings = Object.fromEntries(db.prepare("SELECT key,value FROM settings WHERE key IN ('mcp-profile','response-detail','cache-limit-mib','cache-enabled')").all().map((r) => [r.key, r.value]));
  const sessions = db.prepare("SELECT session,client,client_version AS clientVersion,profile,profile_source AS profileSource,transport,pid,started,last_seen AS lastSeen,peak_rss AS peakRss,ended FROM mcp_sessions ORDER BY started DESC LIMIT 32").all().map((r) => ({ ...r }));
  const latest = session ?? sessions.find((s) => !s.ended)?.session ?? sessions[0]?.session ?? null;
  const live = (s) => {
    if (s.ended) return false;
    try { process.kill(s.pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
  };
  const revisions = db.prepare("SELECT id,name,report_revision AS revision,CASE WHEN json_valid(info) THEN json_extract(info,'$.engineRevision') END AS engine FROM projects WHERE approved=1 ORDER BY name LIMIT 64").all()
    .map((r) => ({ project: r.id, name: r.name, revision: `r:${r.id.slice(0, 12)}:${r.revision}:${r.engine ?? "legacy"}` }));
  const byTool = db.prepare("SELECT tool, kind, count(*) AS n, coalesce(sum(bytes),0) AS bytes, round(avg(local_ms),2) AS avgMs FROM mcp_efficiency GROUP BY tool ORDER BY n DESC LIMIT 40").all().map((r) => ({ ...r, estimatedTokens: estimateTokens(r.bytes) }));
  return {
    measured: "bytes, durations, cache events, worker concurrency and resident memory are measured by GhostMCP",
    estimated: "estimatedTokens = ceil(bytes / 4); model token usage is not visible to GhostMCP",
    settings: { profile: ["compact", "standard", "full"][settings["mcp-profile"] ?? 2], detail: ["brief", "standard", "detailed"][settings["response-detail"] ?? 0],
      cacheLimitMiB: settings["cache-limit-mib"] ?? 256, cacheEnabled: (settings["cache-enabled"] ?? 1) === 1 },
    clients: sessions.filter(live).map((s) => ({ session: s.session, client: s.client, profile: s.profile, transport: s.transport, started: s.started, lastSeen: s.lastSeen })),
    sessions,
    session: latest ? { id: latest, ...summarize(db.prepare(aggregate + " WHERE session=? GROUP BY kind").all(latest)) } : null,
    cumulative: summarize(db.prepare(aggregate + " GROUP BY kind").all()),
    byTool,
    revisions,
    modelTokens: "Not visible to GhostMCP. Codex reports model token usage to its own client (codex exec --json turn.completed usage).",
  };
}

export function setEfficiencySetting(db, key, value) {
  const allowed = { "mcp-profile": ["compact", "standard", "full"], "response-detail": ["brief", "standard", "detailed"] };
  let code;
  if (allowed[key]) {
    code = allowed[key].indexOf(value);
    if (code < 0) throw Error("Expected one of " + allowed[key].join(", "));
  } else if (key === "cache-limit-mib") {
    code = Number(value);
    if (!Number.isInteger(code) || code < 16 || code > 8192) throw Error("Cache limit must be 16-8192 MiB");
  } else if (key === "cache-enabled") {
    if (!["on", "off"].includes(value)) throw Error("Expected on or off");
    code = value === "on" ? 1 : 0;
  } else throw Error("Unknown efficiency setting");
  db.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, code);
  return { key, value };
}

export function resetEfficiency(db) {
  return { removed: db.prepare("DELETE FROM mcp_efficiency").run().changes };
}
