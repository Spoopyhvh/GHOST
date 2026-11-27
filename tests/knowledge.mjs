import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import {
  indexKnowledge,
  installKnowledge,
  knowledgeOutputSchemas,
  registerKnowledgeTools,
  revalidateKnowledge,
} from "../server/knowledge.mjs";

const db = new DatabaseSync(":memory:");
db.exec(
  "PRAGMA foreign_keys=ON;" +
    "CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,report TEXT NOT NULL," +
    " report_revision INTEGER NOT NULL DEFAULT 0,approved INTEGER NOT NULL)",
);
installKnowledge(db);
installKnowledge(db); // additive installation is idempotent
const schema = knowledgeOutputSchemas(z);
const handlers = new Map();
registerKnowledgeTools(
  (name, _description, params, logic) => {
    handlers.set(name, { input: z.object(params), logic });
  },
  { db, project: z.string().regex(/^[0-9a-f]{64}$/), z },
);
function invoke(name, arguments_) {
  const { input, logic } = handlers.get(name);
  const args = input.parse(arguments_);
  const data = logic(args);
  schema[name].parse(data);
  revalidateKnowledge(db, name, args, data);
  return data;
}

function save(id, data, approved = true) {
  db.prepare("INSERT INTO projects VALUES(?,?,?,?,?)").run(
    id,
    "fixture " + id[0],
    JSON.stringify(data),
    0,
    Number(approved),
  );
}

const first = "a".repeat(64);
const second = "b".repeat(64);
const privateProject = "c".repeat(64);
const snapshot = JSON.parse(
  execFileSync("dist/GhostCLI", ["fixtures/branches-arm64"]),
);
const joins = JSON.parse(
  execFileSync("dist/GhostCLI", ["fixtures/joins-arm64.o"]),
);
save(first, snapshot);
save(second, joins);
save(privateProject, snapshot, false);
assert.throws(() => indexKnowledge(db, privateProject), /approved project/);
assert.throws(
  () => invoke("knowledge_query", { project: first }),
  /No knowledge index/,
);

const firstIndex = indexKnowledge(db, first);
assert(firstIndex.nodes > snapshot.instructions.length);
assert(firstIndex.edges > snapshot.xrefs.length);
assert.deepEqual(indexKnowledge(db, first), firstIndex);
indexKnowledge(db, second);

const main = invoke("knowledge_query", {
  project: first,
  kind: "function",
  prefix: "_mai",
}).items[0];
const tally = invoke("knowledge_query", {
  project: first,
  kind: "function",
  prefix: "_tal",
}).items[0];
assert.equal(main.kind, "function");
assert.equal(main.label, "_main");
assert.equal(tally.label, "_tally");
assert(
  invoke("knowledge_query", {
    project: first,
    address: tally.address,
  }).items.some((item) => item.id === tally.id),
);
const outgoing = invoke("knowledge_get_relationships", {
  project: first,
  node: main.id,
  direction: "outgoing",
  relation: "calls",
});
const path = outgoing.items.find((row) => row.target === tally.id);
assert(path);
assert(
  snapshot.xrefs.some(
    (xref) =>
      xref.kind === "call" &&
      xref.from === path.evidenceAddress &&
      xref.to === tally.address,
  ),
);
assert(
  invoke("knowledge_get_relationships", {
    project: first,
    node: tally.id,
    direction: "incoming",
    relation: "calls",
  }).items.some((edge) => edge.source === main.id),
);
assert(
  invoke("knowledge_trace_dependencies", {
    project: first,
    node: main.id,
  }).items.some((entry) => entry.depth === 1 && entry.node.id === tally.id),
);
assert(
  invoke("knowledge_trace_dependencies", {
    project: first,
    node: main.id,
    depth: 0,
  }).truncated,
);
assert.equal(
  invoke("knowledge_trace_dependencies", {
    project: first,
    node: main.id,
    maxNodes: 1,
  }).total,
  1,
);
assert(
  invoke("knowledge_trace_dependencies", {
    project: first,
    node: main.id,
    maxNodes: 1,
  }).truncated,
);

const values = invoke("knowledge_query", {
  project: second,
  kind: "value",
  prefix: "w2_phi",
});
assert(values.items.length);
const dependencies = invoke("knowledge_trace_dependencies", {
  project: second,
  node: values.items[0].id,
  relation: "depends-on",
});
assert(
  dependencies.items.some(
    (item) => item.node.kind === "constant" && item.node.label === "0x13",
  ),
);
assert(
  invoke("knowledge_get_relationships", {
    project: first,
    node: "binary",
    relation: "depends-on",
  }).items.some((edge) => edge.detail === "listed-library"),
);

const extracted = invoke("atlas_search_literals", {
  kind: "string",
  prefix: "GHOST compiler",
});
assert.equal(extracted.items[0].project, first);
assert.equal(extracted.items[0].label, "GHOST compiler fixture");
assert(extracted.items.every((row) => row.project !== privateProject));
assert.equal(
  invoke("atlas_search_literals", {
    kind: "string",
    prefix: "GHOST compiler",
    offset: 131072,
  }).next,
  null,
);
assert.throws(() =>
  invoke("atlas_search_literals", {
    kind: "string",
    prefix: "GHOST compiler",
    offset: 131073,
  }),
);
assert(
  invoke("atlas_search_literals", {
    kind: "constant",
    prefix: "0x13",
    project: second,
  }).items.length,
);
const part = invoke("knowledge_query", {
  project: first,
  kind: "instruction",
  limit: 1,
});
assert.equal(part.next, 1);
assert.notEqual(
  invoke("knowledge_query", {
    project: first,
    kind: "instruction",
    limit: 1,
    offset: part.next,
  }).items[0].id,
  part.items[0].id,
);

db.prepare("UPDATE projects SET approved=0 WHERE id=?").run(first);
assert.throws(
  () => revalidateKnowledge(db, "atlas_search_literals", {}, extracted),
  /revoked/,
);
assert.throws(
  () => revalidateKnowledge(db, "knowledge_query", { project: first }, part),
  /revoked/,
);
assert.deepEqual(
  invoke("atlas_search_literals", { kind: "string", prefix: "GHOST compiler" })
    .items,
  [],
);
assert.throws(
  () => invoke("knowledge_query", { project: first }),
  /No knowledge index/,
);
db.prepare("UPDATE projects SET approved=1,report_revision=1 WHERE id=?").run(
  first,
);
assert.throws(
  () => invoke("knowledge_query", { project: first }),
  /No knowledge index/,
);
assert.equal(indexKnowledge(db, first).revision, 1);
assert.throws(
  () => revalidateKnowledge(db, "knowledge_query", { project: first }, part),
  /changed/,
);
assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);

db.exec(
  "CREATE TRIGGER reject_index_edge BEFORE INSERT ON knowledge_edge BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
);
assert.throws(() => indexKnowledge(db, first), /test rollback/);
assert.equal(invoke("knowledge_query", { project: first }).revision, 1);
db.exec("DROP TRIGGER reject_index_edge");

// A bounded cycle remains complete when it leads only to already visited nodes.
const cycleProject = "d".repeat(64);
const a = "0x10000000000000";
const b = "0x10000000000100";
save(cycleProject, {
  info: { architecture: "arm64" },
  functions: [
    { name: "a", address: a, end: "0x10000000000004" },
    { name: "b", address: b, end: "0x10000000000104" },
  ],
  instructions: [
    { address: a, mnemonic: "bl" },
    { address: b, mnemonic: "bl" },
  ],
  xrefs: [
    { from: a, to: b, kind: "call" },
    { from: b, to: a, kind: "call" },
    { from: a, to: a, kind: "call" },
  ],
  strings: [
    { address: "0x10000000000200", text: "Rate_100%" },
    { address: "0x10000000000300", text: "Rate!100%" },
    {
      address: "0x10000000000400",
      text: "Label" + String.fromCodePoint(0x10ffff) + "suffix",
    },
  ],
});
indexKnowledge(db, cycleProject);
const cycle = invoke("knowledge_trace_dependencies", {
  project: cycleProject,
  node: "function:" + a,
  depth: 1,
});
assert.equal(cycle.total, 2);
assert.equal(cycle.truncated, false);
const incident = invoke("knowledge_get_relationships", {
  project: cycleProject,
  node: "function:" + a,
  relation: "calls",
});
assert.equal(incident.total, 3);
assert.equal(
  incident.items.filter((edge) => edge.source === edge.target).length,
  1,
);
assert.equal(
  invoke("atlas_search_literals", {
    kind: "string",
    prefix: "RATE_",
    project: cycleProject,
  }).items[0].label,
  "Rate_100%",
);
assert.equal(
  invoke("atlas_search_literals", {
    kind: "string",
    prefix: "Label" + String.fromCodePoint(0x10ffff),
  }).items.length,
  1,
);

const denseProject = "e".repeat(64);
save(denseProject, {
  info: { architecture: "arm64" },
  strings: Array.from({ length: 4100 }, (_, i) => ({
    address: "0x" + i.toString(16),
    text: "Item",
  })),
});
assert.deepEqual(indexKnowledge(db, denseProject).clipped, ["strings"]);
assert.deepEqual(
  invoke("knowledge_query", { project: denseProject, kind: "string", limit: 4 })
    .limits,
  ["strings"],
);

console.log(
  "PASS Knowledge graph from GhostCore fixtures, SSA values and literals, bounded traversal, transactional rebuild, and live grant/revision checks",
);
