// A disposable SQLite registry lets the proof read path see damaged derived
// records without modifying the original fixture or any personal project.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.env.GHOST_AUDIT_ROOT || ".");
const folder = mkdtempSync(join(tmpdir(), "ghost-proof-registry-"));
const store = join(folder, "temp-store");
const env = { ...process.env, GHOST_STORE: store };
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const client = new Client({name:"ghost-proof-integrity",version:"1"});
const results = [];
let db;
try {
  const files = [];
  const projects = ["mov w0,w0\nadd x0,x0,#1","add x0,x0,#1"].map((body,i) => {
    const source = join(folder, i+".S"), binary = join(folder,i+".o");
    writeFileSync(source, ".text\n.globl _owned\n_owned:\n"+body+"\nret\n");
    execFileSync("/usr/bin/clang", ["-arch","arm64","-c",source,"-o",binary]);
    files.push({binary, sha256:hash(binary)});
    return execFileSync(join(root,"dist","ghost-project"),["approve",binary],{env,encoding:"utf8"}).trim();
  });
  db = new DatabaseSync(join(store,"projects.sqlite3"));
  const original = projects.map(id => db.prepare("SELECT report FROM projects WHERE id=?").get(id).report);
  const update = db.prepare("UPDATE projects SET report=?, report_revision=report_revision+1 WHERE id=?");
  const patch = (which, change) => {
    const report = JSON.parse(original[which]);
    change(report);
    update.run(JSON.stringify(report), projects[which]);
  };
  await client.connect(new StdioClientTransport({command:join(root,"dist","GhostMCP"),env,stderr:"pipe"}));
  const args = {project:projects[0],other:projects[1],address:"0x0",otherAddress:"0x0",leftCarriers:["x0"],rightCarriers:["x0"]};
  async function check(name, expected) {
    const answer = await client.callTool({name:"ghost_proof_compare_functions",arguments:args});
    const actual = answer.isError ? "tool-error" : answer.structuredContent.data.status;
    results.push({name,expected,actual,pass:actual===expected});
  }
  await check("unedited separate return values","proven-different");
  patch(0, r => { delete r.functions[0].semantic.ssa.find(row => row.op==="copy").operationBits; });
  await check("damaged operand-width evidence","unsupported");
  // A consistently edited copy must still disagree with the saved capture.
  patch(0, r => {
    const model = r.functions[0].semantic;
    model.ir.find(row => row.op === "copy").valueBits = 64;
    model.ssa.find(row => row.op === "copy").operationBits = 64;
  });
  await check("coherently edited IR and SSA are not instruction evidence", "unsupported");
  patch(0, r => { r.info.analysisMode = "x86_64"; });
  await check("changed decoding profile cannot replace capture identity", "unsupported");
  patch(0, r => { r.info.engineRevision="7.0.0"; });
  await check("stale left snapshot","unsupported");
  update.run(original[0],projects[0]);
  patch(1, r => { r.info.engineRevision="8.0.0"; });
  await check("stale right snapshot","unsupported");
  update.run(original[1],projects[1]);
  await check("restored original records","proven-different");
  for (const {binary,sha256} of files) assert.equal(hash(binary),sha256);
  console.log(JSON.stringify({transport:"SDK stdio", inputHashesUnchanged:true,results},null,2));
  if (results.some(row=>!row.pass)) process.exitCode=1;
} finally {
  await client.close();
  db?.close();
  rmSync(folder,{recursive:true,force:true});
}
