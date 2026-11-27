// Synthetic registries model historical schemas with and without a sharing column.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const base = resolve(".");
const legacyCheckout = process.argv[2];
const entry = join(base, "server/admin.mjs");
const bin = join(base, "fixtures/joins-arm64.o");
const report = JSON.parse(execFileSync(join(base, "dist/GhostCLI"), [bin]));
const bytes = readFileSync(bin);
const results = [];
for (const hasApproval of [false, true]) {
  const store = mkdtempSync(join(tmpdir(), "ghost-review-"));
  const env = { ...process.env, GHOST_STORE: store };
  const call = (...args) =>
    execFileSync(process.execPath, [entry, ...args], {
      env,
      encoding: "utf8",
    }).trim();
  const json = (...args) => JSON.parse(call(...args));
  const fails = (...args) => {
    const result = spawnSync(process.execPath, [entry, ...args], {
      env,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, "expected refusal: " + args[0]);
    return result.stderr;
  };
  const ids = ["a", "b", "c", "d", "e"].map((x) => x.repeat(64));
  const db = new DatabaseSync(join(store, "projects.sqlite3"));
  try {
    db.exec(
      "CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,info TEXT,report TEXT,source BLOB" +
        (hasApproval ? ",approved INTEGER NOT NULL DEFAULT 0)" : ")"),
    );
    ids.forEach((id, i) => {
      const values = [
        id,
        "fixture-" + i,
        JSON.stringify(report.info),
        JSON.stringify(report),
        bytes,
      ];
      if (hasApproval) values.push(Number(i < 4));
      db.prepare(
        "INSERT INTO projects VALUES(" + values.map(() => "?").join(",") + ")",
      ).run(...values);
    });
    const initial = json("grant-review", "0", "2");
    assert.equal(initial.total, hasApproval ? 4 : 0);
    assert.equal(initial.held, 0);
    assert.equal(initial.unreviewed, initial.total);
    assert.deepEqual(json("list"), []);
    assert(initial.items.every((row) => !row.approved));
    assert.deepEqual(
      initial.items.map((x) => x.id),
      hasApproval ? ids.slice(0, 2) : [],
    );
    assert.equal(initial.next, hasApproval ? 2 : null);
    if (!hasApproval) {
      assert.deepEqual(json("grant-review-hold-all"), { held: 0 });
      assert.match(
        fails("grant-review-decide", ids[0], "held", "keep"),
        /changed|unavailable/i,
      );
      assert.deepEqual(json("list"), []);
      call("grant", ids[0]);
      assert.equal(json("grant-review").total, 0);
      results.push(
        "schema_without_approval_stays_private_and_is_never_review_eligible",
      );
      continue;
    }
    assert.deepEqual(
      json("grant-review", "2", "2").items.map((x) => x.id),
      ids.slice(2, 4),
    );
    assert.match(fails("grant", ids[0]), /explicit local review/i);
    assert.match(fails("grant-review", "-1", "1"), /page/i);
    assert.match(fails("grant-review", "0", "9999"), /page/i);
    const fresh = call("approve", bin);
    assert.equal(json("grant-review").total, 4);
    call("offline");
    const approvedEvidence = json(
      "evidence-capture",
      ids[0],
      report.instructions[0].address,
      "fixture note",
      "operator",
    );
    call("evidence-share", ids[0], approvedEvidence.id, "on");
    const privateEvidence = json(
      "evidence-capture",
      ids[0],
      report.instructions[0].address,
      "private",
      "operator",
    );
    const revision = () =>
      db
        .prepare("SELECT value FROM settings WHERE key='visibility-revision'")
        .get().value;
    const before = revision();
    const response = json("grant-review-decide", ids[0], "unreviewed", "hold");
    assert.deepEqual(response, {
      id: ids[0],
      decision: "hold",
      approved: false,
    });
    assert.equal(revision(), before, "Reviewing an already paused grant leaves delivery scope intact");
    assert.match(fails("grant", ids[0]), /held/i);
    assert.deepEqual(json("grant-review-hold-all"), { held: 3 });
    assert.deepEqual(json("grant-review-hold-all"), { held: 0 });
    assert.deepEqual(
      json("list").map((x) => x.id),
      [fresh],
    );
    assert.equal(json("grant-review").held, 4);
    assert.match(
      fails("grant-review-decide", ids[0], "unreviewed", "keep"),
      /changed|unavailable/i,
    );
    assert.equal(
      json("grant-review-decide", ids[0], "held", "keep").approved,
      true,
    );
    assert.equal(
      json("evidence-get", ids[0], privateEvidence.id).shared,
      false,
    );
    assert.equal(
      json("evidence-get", ids[0], approvedEvidence.id).shared,
      true,
    );
    assert.equal(json("privacy").offline, true);
    const competing = await Promise.allSettled(
      ["keep", "revoke"].map((action) =>
        promisify(execFile)(
          process.execPath,
          [entry, "grant-review-decide", ids[1], "held", action],
          { env },
        ),
      ),
    );
    assert.equal(competing.filter((x) => x.status === "fulfilled").length, 1);
    assert.match(
      competing.find((x) => x.status === "rejected").reason.stderr,
      /changed|unavailable/i,
    );
    assert.equal(
      json("grant-review-decide", ids[2], "held", "revoke").approved,
      false,
    );
    call("revoke", ids[3]);
    assert.equal(json("grant-review").total, 0);
    assert.equal(json("library").length, 6);
    const history = db
      .prepare(
        "SELECT previous_state,decision FROM legacy_grant_decisions ORDER BY sequence",
      )
      .all();
    assert.equal(history.length, 8);
    assert.equal(
      history.filter(
        (row) => row.previous_state === "unreviewed" && row.decision === "hold",
      ).length,
      4,
    );
    assert.equal(
      history.filter((row) => row.previous_state === "held").length,
      4,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    results.push(
      "one_time_inventory_private_and_new_grant_exclusion",
      "independent_record_permissions_and_offline",
      "default_denial_atomic_and_idempotent_hold",
      "stale_request_and_concurrent_decisions",
      "ordinary_revoke_resolves_held_queue_and_preserves_projects",
    );
  } finally {
    db.close();
    rmSync(store, { recursive: true, force: true });
  }
}
if (legacyCheckout) {
  // Open the same disposable store with two real release implementations.
  const store = mkdtempSync(join(tmpdir(), "ghost-grant-migration-"));
  const env = { ...process.env, GHOST_STORE: store };
  const oldEntry = resolve(legacyCheckout, "server/admin.mjs");
  const tool = (entry, ...args) =>
    execFileSync(process.execPath, [entry, ...args], {
      env,
      encoding: "utf8",
    }).trim();
  const old = (...args) => tool(oldEntry, ...args);
  const current = (...args) => JSON.parse(tool(entry, ...args));
  try {
    const shared = old("approve", bin),
      other = old("approve", bin, "auto", "0", "4000");
    const hidden = old("save", bin, "auto", "0", "4096");
    const evidence = JSON.parse(
      old(
        "evidence-capture",
        shared,
        report.instructions[0].address,
        "unpublished fixture note",
        "local",
      ),
    );
    assert.equal(current("grant-review").total, 2);
    assert.deepEqual(JSON.parse(old("list")), []);
    const previousApproval = spawnSync(process.execPath, [oldEntry, "grant", shared], { env, encoding: "utf8" });
    assert.equal(previousApproval.status, 1);
    assert.match(previousApproval.stderr, /explicit local review/i);
    assert.equal(
      current("grant-review").items.some((row) => row.id === hidden),
      false,
    );
    assert.equal(current("grant-review-hold-all").held, 2);
    assert.deepEqual(JSON.parse(old("list")), []);
    for (const args of [
      ["grant", shared],
      ["approve", bin],
    ]) {
      const rejected = spawnSync(process.execPath, [oldEntry, ...args], {
        env,
        encoding: "utf8",
      });
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /held/i);
    }
    assert.equal(old("save", bin), shared);
    assert.equal(current("grant-review").held, 2);
    assert.equal(old("revoke", other), "1");
    assert.equal(current("grant-review").held, 1);
    assert.equal(
      current("grant-review-decide", shared, "held", "keep").approved,
      true,
    );
    assert.deepEqual(
      JSON.parse(old("list")).map((i) => i.id),
      [shared],
    );
    assert.equal(current("evidence-get", shared, evidence.id).shared, false);
    assert.equal(current("grant-review").total, 0);
    results.push(
      "actual_legacy_roundtrip_old_regrant_is_denied_old_revoke_wins_and_private_evidence_stays_hidden",
    );
  } finally {
    rmSync(store, { recursive: true, force: true });
  }
}
console.log(
  JSON.stringify({ passed: results.length, checks: results }, null, 2),
);
