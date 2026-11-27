import { DatabaseSync } from "node:sqlite";
import {
  indexKnowledge,
  installKnowledge,
  knowledgeRelationships,
} from "../server/knowledge.mjs";

const percentiles = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.floor(sorted.length * 0.95)],
  };
};
const measure = (iterations, run) => {
  for (let i = 0; i < 10; i++) run(i);
  return percentiles(
    Array.from({ length: iterations }, (_, i) => {
      const start = performance.now();
      run(i);
      return Number((performance.now() - start).toFixed(5));
    }),
  );
};
const datasets = [];
for (const count of [1024, 8192, 32768]) {
  const slots = Array.from(
    { length: count },
    (_, i) => "0x" + (i * 4).toString(16),
  );
  const report = {
    info: { architecture: "arm64" },
    instructions: slots.map((at) => ({ address: at, mnemonic: "b" })),
    xrefs: slots.map((at, i) => ({
      from: at,
      to: slots[(i + 1) % count],
      kind: "jump",
    })),
  };
  const project = "a".repeat(64);
  const db = new DatabaseSync(":memory:");
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,report TEXT,report_revision INTEGER,approved INTEGER)",
  );
  installKnowledge(db);
  db.prepare("INSERT INTO projects VALUES(?,?,?,?,?)").run(
    project,
    "synthetic-reference-list",
    JSON.stringify(report),
    0,
    1,
  );
  const start = performance.now();
  indexKnowledge(db, project);
  const indexMs = performance.now() - start;
  const params = (i) => {
    const at = slots[(i * 97) % count];
    return {
      project,
      node: "instruction:" + at,
      direction: "outgoing",
      relation: "references",
      limit: 8,
      offset: 0,
    };
  };
  datasets.push({
    references: count,
    indexMs: Number(indexMs.toFixed(2)),
    cachedSnapshotScanMs: measure(100, (i) => {
      const at = slots[(i * 97) % count];
      const found = report.xrefs.filter((edge) => edge.from === at);
      if (found.length !== 1) throw Error("Fixture scan mismatch");
    }),
    indexedRelationshipPageMs: measure(100, (i) => {
      if (knowledgeRelationships(db, params(i)).items.length !== 1)
        throw Error("Index lookup mismatch");
    }),
  });
  db.close();
}
console.log(
  JSON.stringify(
    {
      workload:
        "Synthetic native reference snapshots, SQLite in memory, 100 timed queries per dataset and path",
      datasets,
    },
    null,
    2,
  ),
);
