// Exercise the exact local ghost-project commands used by DeclarationEditor.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "ghost-titan-declarations-"));
const env = {...process.env, GHOST_STORE: join(temp, "store")};
const cli = resolve("dist/ghost-project");
const command = (...args) => execFileSync(cli, args, {env, encoding:"utf8"}).trim();
try {
  const asm = join(temp, "sample.s"), image = join(temp, "sample.o");
  writeFileSync(asm, ".text\n.globl _decl\n_decl:\nadd w2,w0,w1\nsub w0,w2,#1\nret\n");
  execFileSync("clang", ["-arch", "arm64", "-c", asm, "-o", image]);
  const project = command("save", image);
  const inspect = () => JSON.parse(command("inspect",project));
  const original = inspect();
  const fn = original.functions.find((f) => f.name === "_decl");
  const address = fn.address;
  const interior = original.instructions[1].address;
  assert.notEqual(interior,address);
  const set = (kind,value) => command("note",project,address,kind,value);
  const notes = () => Object.fromEntries(inspect().notes.map((n) => {
    assert.equal(n.address,address);
    return [n.kind,n.text];
  }));
  const signature = "uint32_t decl(uint32_t left, uint32_t right)";
  set("signature",signature);
  set("type:w2","int32_t");
  set("type:w2","uint32_t");
  for (const [at,kind,value] of [
    [interior,"signature",signature], [interior,"type:w2","int32_t"],
    [address,"type:missing","int32_t"], [address,"signature","bad{}"],
  ]) {
    assert.notEqual(spawnSync(cli, ["note",project,at,kind,value], {env}).status,0);
  }
  assert.deepEqual(notes(), {signature,"type:w2":"uint32_t"});
  command("undo",project);
  assert.deepEqual(notes(), {signature,"type:w2":"int32_t"});
  command("undo",project);
  assert.deepEqual(notes(), {signature});
  command("undo",project);
  assert.deepEqual(notes(), {});
  for (let i=0;i<3;i++) command("redo",project);
  assert.deepEqual(notes(), {signature,"type:w2":"uint32_t"});
  assert.deepEqual(inspect().functions, original.functions);
  console.log("PASS private project declaration and variable edits, function anchoring, invalid writes, three undo/redo steps, unchanged engine evidence");
} finally {
  rmSync(temp,{recursive:true,force:true});
}
