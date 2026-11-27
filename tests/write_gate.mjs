import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { writeApprovedNote } from "../server/privacy.mjs";

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE projects(id TEXT PRIMARY KEY, approved INTEGER NOT NULL);
  CREATE TABLE settings(key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  CREATE TABLE notes(project TEXT,address TEXT,kind TEXT,text TEXT,PRIMARY KEY(project,address,kind));
  INSERT INTO projects VALUES ('fixture',1);
  INSERT INTO settings VALUES ('enabled',1), ('offline',0);
`);
const write = (text) => writeApprovedNote(db, "fixture", "0x0", "comment", text);
const note = () => db.prepare("SELECT text FROM notes").get().text;
write("allowed");
for (const [deny, enable] of [
  ["UPDATE settings SET value=1 WHERE key='offline'", "UPDATE settings SET value=0 WHERE key='offline'"],
  ["UPDATE settings SET value=0 WHERE key='enabled'", "UPDATE settings SET value=1 WHERE key='enabled'"],
  ["UPDATE projects SET approved=0", "UPDATE projects SET approved=1"],
]) {
  db.exec(deny);
  assert.throws(() => write("denied"));
  assert.equal(note(), "allowed");
  db.exec(enable);
}
assert.throws(() => writeApprovedNote(db, "private", "0x0", "comment", "denied"));
assert.equal(db.prepare("SELECT count(*) AS n FROM notes").get().n, 1);
db.close();
console.log("PASS all project grants and offline/disabled states are enforced in the annotation write statement");
