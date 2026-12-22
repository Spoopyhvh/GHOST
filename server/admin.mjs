import {reanalyzeCapture} from "./proof-capture.mjs";
import {partialResult,recoveredLines} from "./partial-result.mjs";
import {isDeepStrictEqual} from "node:util";
import { outdated } from "./engine-revision.mjs";
import { declarationView, checkLayoutEdit } from "./declaration-view.mjs";
import { decideGrant, holdAllGrants, listGrantReview, revokeProject } from "./grant-review.mjs";
import { indexAtlas } from "./atlas.mjs";
import { handleEvidenceAdmin } from "./evidence-admin.mjs";
import { reportExtension } from "../sdk/report.mjs";
import { auditLog, offline, projectIntegrity } from "./privacy.mjs";
import { replay } from "./history.mjs";
import { diffIntervals } from "./diff.mjs";
const [action, ...args] = process.argv.slice(2);
try {
  const { db, approve, reanalyze, listProjects } = action === "backup" ? {} : await import("./store.mjs");
  const localResult = action === "backup"
    ? await (await import("./backup.mjs")).backupRegistry(args)
    : handleEvidenceAdmin(db, action, args);
  if (localResult !== undefined) console.log(JSON.stringify(localResult));
  else if (action === "knowledge-index" && args.length === 1) {
    const { indexKnowledge } = await import("./knowledge.mjs");
    console.log(JSON.stringify(indexKnowledge(db, args[0])));
  } else if (["vm-map", "vm-address"].includes(action) && args[0]) {
    const row = db
      .prepare("SELECT report FROM projects WHERE id=?")
      .get(args[0]);
    if (!row) throw Error("Unknown snapshot");
    const { mapProject } = await import("./vm.mjs");
    const plan = mapProject(db, args[0], JSON.parse(row.report));
    let value = plan;
    if (action === "vm-address") {
      const { translateImage } = await import("../Sources/GhostVM/image.mjs");
      value = translateImage(plan, args[1], Number(args[2] ?? 1));
    }
    console.log(JSON.stringify(value));
  } else if (action === "atlas-index" && args.length === 1)
    console.log(JSON.stringify(indexAtlas(db, args[0])));
  else if (
    ["save", "approve"].includes(action) &&
    args.length >= 1 &&
    args.length <= 4
  )
    console.log(
      approve(args[0], args[1], args[2], action === "approve", args[3]),
    );
  else if (action === "reanalyze" && args.length === 1) console.log(reanalyze(args[0]));
  else if (action === "grant-review")
    console.log(JSON.stringify(listGrantReview(db, args)));
  else if (action === "grant-review-decide" && args.length === 3)
    console.log(JSON.stringify(decideGrant(db, ...args)));
  else if (action === "grant-review-hold-all" && args.length === 0)
    console.log(JSON.stringify(holdAllGrants(db)));
  else if (action === "revoke" && args.length === 1)
    console.log(revokeProject(db, args[0]));
  else if (action === "library")
    console.log(
      JSON.stringify(
        db
          .prepare("SELECT id,name,approved FROM projects ORDER BY name,id")
          .all(),
      ),
    );
  else if (action === "attach-debug" && args.length === 2) {
    const { attachDebug } = await import("./debug.mjs");
    console.log(JSON.stringify(attachDebug(...args)));
  } else if (["undo", "redo"].includes(action) && args.length === 1)
    console.log(JSON.stringify(replay(db, args[0], action === "redo")));
  else if (action === "grant")
    console.log(
      db.prepare("UPDATE projects SET approved=1 WHERE id=?").run(args[0])
        .changes,
    );
  else if (action === "bridge-export" && args.length === 1) {
    const { exportNotes } = await import("../sdk/bridge.mjs");
    console.log(JSON.stringify(exportNotes(db, args[0])));
  } else if (
    action === "bridge-import" &&
    (args.length === 2 || (args.length === 3 && args[2] === "--apply"))
  ) {
    const { bridgeFileLimit, importNotes } = await import("../sdk/bridge.mjs");
    const { readLocalSpec } = await import("./local-spec.mjs");
    const document = readLocalSpec(args[1], bridgeFileLimit);
    console.log(JSON.stringify(importNotes(db, args[0], document, args[2] === "--apply")));
  } else if (["report-extension", "script-run"].includes(action) && args.length === 2) {
    const script = action === "script-run";
    const query = "SELECT report FROM projects WHERE id=?" + (script ? " AND approved=1" : "");
    const row = db.prepare(query).get(args[0]);
    if (!row) throw Error(script ? "Choose an approved local project" : "Unknown local project");
    const { readLocalSpec } = await import("./local-spec.mjs");
    const operation = script
      ? (await import("../sdk/program.mjs")).runAnalysisProgram
      : reportExtension;
    console.log(JSON.stringify(operation(JSON.parse(row.report), readLocalSpec(args[1]))));
  } else if (action === "inventory" || action === "diff") {
    const report = (id) => {
      const row = db.prepare("SELECT report FROM projects WHERE id=?").get(id);
      if (!row) throw Error("Unknown project");
      return JSON.parse(row.report);
    };
    const left = report(args[0]);
    if (action === "inventory")
      console.log(
        JSON.stringify(
          left.functions.map((f) => ({ address: f.address, name: f.name })),
        ),
      );
    else {
      const right = report(args[2]);
      if (outdated(left) !== outdated(right))
        throw Error("One of these projects was saved by an older GHOST engine. Open it and analyze it again before comparing.");
      const f = left.functions.find((f) => f.address === args[1]),
        g = right.functions.find((f) => f.address === args[3]);
      const offset = Number(args[4] ?? 0);
      if (!f || !g || !Number.isSafeInteger(offset) || offset < 0)
        throw Error("Expected function starts and a page offset");
      console.log(
        JSON.stringify(diffIntervals(left, f, right, g, offset, 64, args[5])),
      );
    }
  } else if (action === "replay-blocker" && args.length===2) {
    const [id,address]=args;
    const row=db.prepare("SELECT report FROM projects WHERE approved=1 AND id=?").get(id);
    if(!row)throw Error("Project unavailable or access revoked");
    const saved=JSON.parse(row.report), fresh=reanalyzeCapture(db,id,saved);
    const get=(r)=>r.functions.find(f=>f.address===address);
    const before=get(saved), after=get(fresh);
    if(!before || !after)throw Error("Function entry absent in stored or fresh analysis");
    const current=partialResult(fresh,after);
    console.log(JSON.stringify({project:id,address,reproduced:!!current && isDeepStrictEqual(before.firstBlocker,after.firstBlocker),
      previous:before.firstBlocker??null,current,recovered:!!recoveredLines(after)||after.semantic?.status==="modeled"}));
  } else if (action === "inspect") {
    const row = db
      .prepare("SELECT report FROM projects WHERE id=?")
      .get(args[0]);
    if (!row) throw Error("Unknown snapshot");
    const report = JSON.parse(row.report),
      notes = db
        .prepare("SELECT address,kind,text FROM notes WHERE project=?")
        .all(args[0]);
    const names = new Map(
      notes.filter((n) => n.kind === "name").map((n) => [n.address, n.text]),
    );
    for (const f of report.functions)
      if (names.has(f.address)) f.name = names.get(f.address);
    console.log(JSON.stringify({ ...declarationView(report, notes), notes, ...(outdated(report) ? { outdated: true } : {}) }));
  } else if (action === "source") {
    const row = db
      .prepare("SELECT source FROM projects WHERE id=?")
      .get(args[0]);
    if (!row) throw Error("Unknown snapshot");
    process.stdout.write(row.source);
  } else if (action === "note") {
    const [id, address, kind, text] = args;
    const layout = kind?.startsWith("layout:") || kind?.startsWith("member:") || kind?.startsWith("local:");
    if (
      (!layout && !["bookmark", "comment", "name", "signature"].includes(kind) &&
        !kind?.startsWith("type:")) ||
      !text ||
      text.length > 256
    )
      throw Error("Expected a note of 1–256 characters");
    const row = db.prepare("SELECT report FROM projects WHERE id=?").get(id);
    if (!row) throw Error("Save the project first");
    const r = JSON.parse(row.report);
    if (layout) checkLayoutEdit(r, db.prepare("SELECT address,kind,text FROM notes WHERE project=?").all(id), address, kind, text);
    if (kind === "signature" && !/^[A-Za-z0-9_ (),*]+$/.test(text))
      throw Error("Invalid signature characters");
    if (
      kind.startsWith("type:") &&
      (!["uint32_t", "int32_t"].includes(text) ||
        !r.functions
          .find((f) => f.address === address)
          ?.semantic?.ssa?.some((x) => x.register === kind.slice(5)))
    )
      throw Error("Unknown modeled variable or scalar type");
    if (
      !(
        layout || kind === "name" || kind === "signature" || kind.startsWith("type:")
          ? r.functions
          : r.instructions
      ).some((i) => i.address === address)
    )
      throw Error("Unknown address");
    db.prepare(
      "INSERT INTO notes VALUES (?,?,?,?) ON CONFLICT(project,address,kind) DO UPDATE SET text=excluded.text",
    ).run(id, address, kind, text);
  } else if (action === "enabled")
    console.log(
      db.prepare("SELECT value FROM settings WHERE key='enabled'").get().value,
    );
  else if (["enable", "disable"].includes(action))
    db.prepare("UPDATE settings SET value=? WHERE key='enabled'").run(
      Number(action === "enable"),
    );
  else if (action === "audit") console.log(JSON.stringify(auditLog(db)));
  else if (action === "verify" && args.length === 1) {
    const result = projectIntegrity(db, args[0]);
    console.log(JSON.stringify(result));
    if (result.status === "mismatch") process.exitCode = 1;
  } else if (action === "privacy")
    console.log(JSON.stringify({ offline: offline(db), telemetry: false }));
  else if (action === "offline" || action === "online")
    db.prepare("UPDATE settings SET value=? WHERE key='offline'").run(
      Number(action === "offline"),
    );
  else if (action === "list") console.log(JSON.stringify(listProjects()));
  else if (["efficiency-stats", "efficiency-set", "efficiency-reset", "cache-stats", "cache-clear"].includes(action)) {
    const { efficiencyReport, setEfficiencySetting, resetEfficiency } = await import("./efficiency/stats.mjs");
    const { cacheStats, clearCache } = await import("./efficiency/cache.mjs");
    const { storeDir } = await import("./store.mjs");
    if (action === "efficiency-stats") {
      const report = efficiencyReport(db, args[0] ?? null);
      report.cache = cacheStats(storeDir);
      console.log(JSON.stringify(report));
    } else if (action === "efficiency-set" && args.length === 2)
      console.log(JSON.stringify(setEfficiencySetting(db, args[0], args[1])));
    else if (action === "efficiency-reset") console.log(JSON.stringify(resetEfficiency(db)));
    else if (action === "cache-stats") console.log(JSON.stringify(cacheStats(storeDir)));
    else if (action === "cache-clear") {
      if (args[0] && !/^[a-f0-9]{64}$/.test(args[0])) throw Error("Expected a project ID");
      console.log(JSON.stringify(clearCache(storeDir, args[0] ?? null)));
    } else throw Error("Usage: ghost-project efficiency-set mcp-profile|response-detail|cache-limit-mib|cache-enabled VALUE");
  } else
    throw Error(
      "Usage: ghost-project approve FILE [mode] [slice] | list | revoke ID",
    );
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
