// Paired process-inclusive measurements for the private repeat-save path.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";

const before = process.argv[2], after = process.argv[3] ?? ".";
if (!before) throw Error("Pass the built pre-audit checkout and optionally the audited checkout");
const root = mkdtempSync(join(tmpdir(), "ghost-cache-perf-"));
const object = readFileSync(resolve(after, "fixtures/joins-arm64.o"));
const cases = [];
try {
  for (const size of [object.length, 32 * 1024, 4 * 1024 * 1024]) {
    const input = join(root, `input-${size}.o`);
    const bytes = Buffer.alloc(size);
    object.copy(bytes);
    writeFileSync(input, bytes);
    const configs = [before, after].map((checkout, i) => {
      const store = join(root, `db-${size}-${i}`);
      mkdirSync(store);
      const exec = () => execFileSync(resolve(checkout, "dist/ghost-project"), ["save", input],
        {env:{...process.env,GHOST_STORE:store},timeout:30000,encoding:"utf8"}).trim();
      const id = exec();
      const db = new DatabaseSync(join(store, "projects.sqlite3"));
      const revision = () => db.prepare("SELECT report_revision FROM projects WHERE id=?").get(id).report_revision;
      return { exec, id, db, revision, initial: revision(), samples: [] };
    });
    try {
      assert.equal(configs[0].id,configs[1].id);
      for(let round=0;round<15;round++){
        for(const index of round % 2 ? [1,0] : [0,1]){
          const config=configs[index], start=performance.now();
          assert.equal(config.exec(), config.id);
          config.samples.push(Math.round((performance.now()-start)*1000)/1000);
        }
      }
      for(const config of configs) assert.equal(config.revision(),config.initial,"expected an actual cache hit");
      const summary = ({samples}) => {
        const sorted = samples.toSorted((a,b)=>a-b);
        return {medianMs:sorted[7], p90Ms:sorted[13], minMs:sorted[0], maxMs:sorted[14], samplesMs:samples};
      };
      cases.push({bytes:size, before:summary(configs[0]), after:summary(configs[1])});
    } finally { for(const config of configs) config.db.close(); }
  }
} finally { rmSync(root,{recursive:true,force:true}); }
console.log(JSON.stringify({suite:"warm-private-save",trials:15,unit:"milliseconds",cases},null,2));
