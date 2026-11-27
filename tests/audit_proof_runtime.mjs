import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.env.GHOST_AUDIT_ROOT || ".");
const folder = mkdtempSync(join(tmpdir(), "ghost-proof-program-"));
const path = join(folder, "solver 検証.mjs");
const results = [];
try {
  for (const [module, method, spec] of [
    ["proof", "compareExpressions", { width: 8, inputs: [], left: ["add","0xff","0x1"], right:"0x0" }],
    ["memory", "compareMemory", { width:8, inputs:[], arrays:{a:2},
      left:{value:["load",["store","a","0x1","0xf"],"0x1"]},right:{value:"0xf"} }],
  ]) {
    const url = pathToFileURL(join(root, "Sources", "GhostProof", module + ".mjs"));
    writeFileSync(path, 'import { ' + method + ' } from ' + JSON.stringify(url.href) + ';\n' +
      'console.log((await ' + method + '(' + JSON.stringify(spec) + ')).status);\n');
    const child = spawnSync(process.execPath, [path], {
      env:{ LANG:"C", PATH:"/usr/bin:/bin" }, encoding:"utf8", timeout:15000,
    });
    results.push({module, status:child.status, output:child.stdout.trim(), stderr:child.stderr.trim().slice(0,1400)});
  }
  console.log(JSON.stringify({unicodeEntry:true, results},null,2));
  for (const row of results) {
    assert.equal(row.status,0,row.stderr);
    assert.equal(row.output,"proven-equivalent");
  }
} finally { rmSync(folder,{recursive:true,force:true}); }
