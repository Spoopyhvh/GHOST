import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bridgeFileLimit, exportNotes } from "../sdk/bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-bridge-test-"));
const env = { ...process.env, GHOST_STORE: dir };
const fixture = "fixtures/branches-arm64";
const bytes = readFileSync(fixture);
const hash = createHash("sha256").update(bytes).digest("hex");
const path = join(dir, "annotations.json");
const run = (...args) =>
  spawnSync("dist/ghost-project", args, { env, encoding: "utf8" });
function admin(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
function reject(pattern, ...args) {
  const result = run(...args);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, pattern);
}
const json = (...args) => JSON.parse(admin(...args));
const save = (document) => writeFileSync(path, JSON.stringify(document));

try {
  const project = admin("save", fixture);
  admin("offline");
  const initial = json("bridge-export", project);
  const { instructions, functions } = json("inspect", project);
  const start = functions.find((fn) => fn.name === "_tally").address;
  const comment = {
    address: instructions[1].address,
    kind: "comment",
    text: "Observed α; raw content\u0000continues",
  };
  const name = { address: start, kind: "name", text: "fixture_tally" };
  assert.deepEqual(initial, {
    schema: "ghost-annotations/v1",
    project,
    sourceSha256: hash,
    architecture: "arm64",
    notes: [],
  });
  save({ ...initial, notes: [comment, name] });
  assert.deepEqual(json("bridge-import", project, path), {
    schema: initial.schema,
    project,
    mode: "preview",
    newNotes: 2,
    unchanged: 0,
    conflicts: [],
  });
  assert.deepEqual(json("bridge-export", project), initial);
  assert.equal(json("bridge-import", project, path, "--apply").newNotes, 2);
  const imported = json("bridge-export", project);
  assert.deepEqual(imported.notes, [name, comment]);
  assert.equal(json("bridge-import", project, path, "--apply").unchanged, 2);
  writeFileSync(path, run("bridge-export", project).stdout);
  assert.equal(json("bridge-import", project, path).unchanged, 2);
  assert.deepEqual(json("undo", project), { address: start, kind: "name" });
  assert.deepEqual(json("bridge-export", project).notes, [comment]);
  json("redo", project);
  assert.deepEqual(json("bridge-export", project), imported);

  const bookmark = {
    address: start,
    kind: "bookmark",
    text: "Imported anchor",
  };
  save({ ...initial, notes: [bookmark, { ...comment, text: "Other value" }] });
  const preview = json("bridge-import", project, path);
  assert.equal(preview.newNotes, 1);
  assert.deepEqual(preview.conflicts, [
    { address: comment.address, kind: "comment" },
  ]);
  reject(/conflict/, "bridge-import", project, path, "--apply");
  assert.deepEqual(json("bridge-export", project), imported);

  const invalid = [
    [{ ...initial, notes: [bookmark, bookmark] }, /Duplicate/],
    [
      { ...initial, notes: [{ ...bookmark, text: "\ud800" }] },
      /Invalid annotation record/,
    ],
    [
      { ...initial, notes: [bookmark, { ...name, address: comment.address }] },
      /right program location/,
    ],
    [
      { ...initial, notes: [{ ...name, kind: "signature", text: "int f();" }] },
      /signature/,
    ],
    [
      {
        ...initial,
        notes: [{ ...name, kind: "type:invented", text: "uint32_t" }],
      },
      /scalar variable/,
    ],
    [{ ...initial, project: "0".repeat(64) }, /for this snapshot/],
    [{ ...initial, sourceSha256: "0".repeat(64) }, /Source identity/],
    [{ ...initial, architecture: "x86_64" }, /Source identity/],
    [{ ...initial, notes: Array(1025).fill(bookmark) }, /for this snapshot/],
  ];
  for (const [document, expected] of invalid) {
    save(document);
    reject(expected, "bridge-import", project, path, "--apply");
  }
  writeFileSync(path, " ".repeat(bridgeFileLimit + 1));
  reject(/byte budget/, "bridge-import", project, path);
  reject(/regular JSON file/, "bridge-import", project, dir);

  const db = new DatabaseSync(join(dir, "projects.sqlite3"));
  try {
    db.exec(
      "CREATE TRIGGER bridge_test_abort BEFORE INSERT ON notes WHEN NEW.kind='bookmark' BEGIN SELECT RAISE(ABORT,'controlled insert failure'); END;",
    );
    const earlier = { ...comment, address: instructions[2].address };
    save({ ...initial, notes: [earlier, bookmark] });
    reject(
      /controlled insert failure/,
      "bridge-import",
      project,
      path,
      "--apply",
    );
    assert.deepEqual(json("bridge-export", project), imported);
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM note_history WHERE project=?")
        .get(project).n,
      2,
    );
    db.exec("DROP TRIGGER bridge_test_abort");
    const syntheticAddress = (index) => "0x" + index.toString(16);
    const insert = db.prepare("INSERT INTO notes VALUES(?,?,?,?)");
    db.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 700; i++)
      insert.run(project, syntheticAddress(i), "comment", "界".repeat(256));
    db.exec("COMMIT");
    assert.throws(() => exportNotes(db, project), /byte budget/);
    reject(/byte budget/, "bridge-export", project);
  } finally {
    db.close();
  }
  assert.deepEqual(readFileSync(fixture), bytes);
  assert.equal(json("library")[0].approved, 0);
  console.log(
    "PASS GhostBridge preview, apply, identity and size limits, rollback, history, private offline operation and original input integrity",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
