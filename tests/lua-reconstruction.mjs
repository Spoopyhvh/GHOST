import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";
import { luaOpcodes } from "../Sources/GhostLua/opcodes.mjs";

const fixtureRoot = "fixtures/lua-bytecode";
const stockDialects = ["lua-5.1.5", "lua-5.2.4", "lua-5.3.6", "lua-5.4.8"];
const dialects = [...stockDialects, "luajit-2.0", "luajit-2.1"];
const fixtures = (dialect, name) =>
  readFileSync(join(fixtureRoot, dialect + "-" + name + ".luac"));
const statuses = [];
let checkedWithRuntime = 0;

function runtimeOracle(dialect, name, body) {
  const root = process.env.GHOST_LUA_COMPILERS;
  if (!root) return;
  const jit = dialect.startsWith("luajit-");
  const folder = jit ? "LuaJIT-" + dialect.slice(7) : dialect;
  const path = join(root, folder, "src", jit ? "luajit" : "lua");
  const fixture = join(fixtureRoot, name + ".lua");
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^LUA_INIT(?:_|$)/.test(key)) delete env[key];
  execFileSync(
    path,
    [...(jit ? ["-joff"] : []), "-e", "local fixture = assert(loadfile(" + JSON.stringify(fixture) + ")); " + body],
    { timeout: 5000, env },
  );
  checkedWithRuntime++;
}

// Test-only evaluator for the closure IR contract. The test selects a known
// closure construction and a single modeled read or write in its prototype.
function captureCells(site, registers, inherited) {
  assert.equal(site.ir.operation, "closure");
  return site.ir.captures.map((capture) => {
    const pool = capture.source.kind === "register" ? registers : inherited;
    const cell = pool[capture.source.index];
    assert(cell, "the encoded slot must refer to an allocated cell");
    return cell;
  });
}

function emulateClosureCellOperation(operation, cells, value) {
  const op = operation.ir;
  if (op.operation === "write-upvalue") {
    assert.deepEqual(op.inputs, [{ kind: "register", index: 0 }]);
    cells[op.outputs[0].index].value = value;
    return null;
  }
  assert.equal(op.operation, "read-upvalue");
  return cells[op.inputs[0].index].value;
}

for (const dialect of dialects) {
  const bytes = fixtures(dialect, "capture-cells");
  const report = analyzeBytecode(bytes);
  assert.deepEqual(report.diagnostics, []);
  const fn = report.functions.find((f) => f.parameters === 1 && f.children.length === 5);
  const child = (site) => report.functions.find((f) => f.id === site.ir.inputs[0].id);
  const sites = fn.instructions.filter((i) => i.ir?.operation === "closure");
  assert.equal(sites.length, 5, dialect);
  const [set, get, inherit, first, second] = sites;
  const byName = [set, get, inherit].map((i) => {
    const [capture] = i.ir.captures;
    assert.deepEqual(capture.source, { kind: "register", index: 1 });
    assert.equal(capture.local.name, "cell");
    assert(capture.local.startPc <= i.pc && i.pc < capture.local.endPc);
    assert(capture.descriptorOffset < bytes.length);
    assert.equal(capture.descriptorPc !== null, dialect === "lua-5.1.5");
    return capture.local;
  });
  assert.deepEqual(byName[0], byName[1]);
  assert.deepEqual(byName[1], byName[2]);
  const sameSlot = [first, second].map((site) => site.ir.captures[0]);
  assert.deepEqual(sameSlot[0].source, sameSlot[1].source);
  assert.equal(sameSlot[0].local.name, sameSlot[1].local.name);
  assert.notEqual(sameSlot[0].local.startPc, sameSlot[1].local.startPc);
  assert(sameSlot[0].local.endPc <= sameSlot[1].local.startPc);

  const frame = [{ value: 3 }, { value: 3 }, {}, {}, {}, {}, { value: -1 }];
  const write = child(set).instructions.find((i) => i.ir?.operation === "write-upvalue");
  const read = child(get).instructions.find((i) => i.ir?.operation === "read-upvalue");
  const nested = child(inherit).instructions.find((i) => i.ir?.operation === "closure");
  assert.deepEqual(nested.ir.captures[0].source, { kind: "upvalue", index: 0 });
  const nestedCells = captureCells(nested, [], captureCells(inherit, frame, []));
  assert.equal(emulateClosureCellOperation(read, nestedCells), 3);
  emulateClosureCellOperation(write, captureCells(set, frame, []), 87);
  assert.equal(emulateClosureCellOperation(read, captureCells(get, frame, [])), 87);
  assert.equal(emulateClosureCellOperation(read, nestedCells), 87);
  const firstCells = captureCells(first, frame, []);
  frame[6] = { value: -2 };
  const secondCells = captureCells(second, frame, []);
  assert.deepEqual([firstCells[0].value, secondCells[0].value], [-1, -2]);

  // Reserved size/index counts may differ by dialect. Edit the encoded
  // descriptor itself and check that it fails closed near the creating site.
  const invalid = Buffer.from(bytes);
  const { descriptorOffset } = get.ir.captures[0];
  if (dialect === "lua-5.1.5") {
    const word = bytes.readUInt32LE(descriptorOffset);
    invalid.writeUInt32LE(((word & 0x7fffff) | (255 << 23)) >>> 0, descriptorOffset);
  } else if (dialect.startsWith("luajit-")) {
    invalid[descriptorOffset] = 255;
  } else invalid[descriptorOffset + 1] = 255;
  const malformed = analyzeBytecode(invalid);
  assert.equal(malformed.functions.find((f) => f.id === fn.id).instructions[get.pc].semantics, "unresolved");
  assert(malformed.diagnostics.some((d) => d.function === fn.id && d.pc === get.pc && /capture/.test(d.message)));

  if (dialect === "lua-5.1.5") {
    // Inline descriptors are authoritative for each individual CLOSURE. An
    // unusual chunk may use different bindings at two sites for one child.
    const twoSites = Buffer.from(bytes);
    const word = twoSites.readUInt32LE(first.offset);
    twoSites.writeUInt32LE(((word & 0x3fff) | (set.fields.bx << 14)) >>> 0, first.offset);
    const varied = analyzeBytecode(twoSites);
    const childWithSites = varied.functions.find((f) => f.id === child(set).id);
    assert.equal(childWithSites.upvalues[0].binding, "site-specific");
    assert.equal(childWithSites.upvalues[0].slot, undefined);
    const parent = varied.functions.find((f) => f.id === fn.id);
    assert.equal(parent.instructions[set.pc].ir.captures[0].source.index, 1);
    assert.equal(parent.instructions[first.pc].ir.captures[0].source.index, 6);
  }
  runtimeOracle(dialect, "capture-cells", [
    "local make = fixture(); local set,get,inherit,first,second = make(3);",
    "local nested = inherit(); assert(get()==3 and nested()==3);",
    "set(87); assert(get()==87 and nested()==87 and first()==-1 and second()==-2);",
    "local freshSet,freshGet = make(10); assert(freshGet()==10);",
    "freshSet(21); assert(freshGet()==21 and get()==87);",
  ].join(" "));
  statuses.push({ dialect, fixture: "capture-cells", supported: 6, partial: fn.pseudocode.status === "partial" ? 1 : 0, unsupported: 0, incorrect: 0 });
}

// Independently evaluate the straight-line modeled subset emitted for this
// fixture. Dynamic tuples are values, so nil slots keep their positions.
function replay(fn, params, rest = []) {
  const registers = [...params];
  const open = new Map();
  const values = (operand) => {
    if (operand.kind === "register") return [registers[operand.index]];
    if (operand.kind === "register-range")
      return Array.from({ length: operand.count }, (_, i) => registers[operand.index + i]);
    if (operand.kind === "open-range") {
      assert(open.has(operand.producerPc));
      return open.get(operand.producerPc);
    }
    assert.equal(operand.kind, "constant");
    const value = fn.constants.find((entry) =>
      entry.index === operand.index && (!operand.pool || entry.pool === operand.pool));
    assert(value, "constant operand must identify its pool entry");
    return [value.value];
  };
  for (const i of fn.instructions) {
    const op = i.ir;
    assert(op, "replay reached an unresolved instruction " + i.opcode);
    if (op.operation === "prepare-varargs") continue;
    const inputs = op.inputs.flatMap(values);
    if (op.operation === "return") return inputs;
    let results;
    if (op.operation === "copy" || op.operation === "constant") results = inputs;
    else if (op.operation === "read-open-varargs" || op.operation === "read-varargs")
      results = rest;
    else {
      assert(["call", "tail-call"].includes(op.operation), op.operation);
      results = inputs[0](...inputs.slice(1));
      if (op.operation === "tail-call") return results;
    }
    const target = op.outputs[0];
    if (!target) continue;
    if (target.kind === "open-range") {
      assert.equal(target.producerPc, i.pc);
      open.set(i.pc, results);
      continue;
    }
    for (let n = 0; n < (target.count ?? 1); n++)
      registers[target.index + n] = results[n] ?? null;
  }
  throw Error("fixture replay never returned");
}

for (const dialect of dialects) {
  const bytes = fixtures(dialect, "open-tuples");
  const report = analyzeBytecode(bytes);
  assert.deepEqual(report.diagnostics, []);
  const isJit = dialect.startsWith("luajit-");
  const fn = (line) => report.functions.find((f) => f.id !== report.info.root && f.range.startLine === line);
  const pass = fn(1), emit = fn(4), tail = fn(7), relay = fn(10), take = fn(14), makeTable = fn(18);
  const targets = [pass, emit, tail, relay, take, makeTable];
  assert(targets.every(Boolean));
  assert.deepEqual(replay(pass, [], [11, null, 13]), [11, null, 13]);
  assert.deepEqual(replay(pass, [], []), []);
  assert.deepEqual(replay(emit, [(v) => [v, null, v + 1], 7]), ["prefix", 7, null, 8]);
  assert.deepEqual(replay(tail, [(...values) => values], [7, null, 8]), ["prefix", 7, null, 8]);
  assert.deepEqual(replay(relay, [(...values) => [values.length, values[2]], (v) => [v, null, v + 1], 7]), [3, 8]);
  assert.deepEqual(replay(take, [], [11]), [11, null]);
  assert(
    makeTable.instructions.some(
      (i) => ["SETLIST", "TSETM"].includes(i.opcode) && i.semantics === "unresolved",
    ),
  );
  assert.equal(makeTable.pseudocode.status, "partial");
  if (!isJit) {
    // A forged additional edge into RETURN must not inherit an arbitrary
    // stack top. This mutation is never submitted to a reference VM.
    const mutated = Buffer.from(bytes);
    const consumer = pass.instructions.find((i) => i.ir?.resultMode === "all");
    const alternate = pass.instructions[consumer.pc + 1];
    const modern = report.info.version === "5.4";
    const jump = luaOpcodes[report.info.version].indexOf("JMP");
    const delta = consumer.pc - alternate.pc - 1;
    const instruction = modern
      ? ((delta + 16777215) << 7) | jump
      : ((delta + 131071) << 14) | jump;
    mutated.writeUInt32LE(instruction >>> 0, alternate.offset);
    const changed = analyzeBytecode(mutated).functions.find((f) => f.id === pass.id);
    assert.equal(changed.instructions[consumer.pc].semantics, "unresolved");
    assert(changed.instructions[alternate.pc].successors.some((e) => e.target === consumer.pc));
  } else {
    const mutated = Buffer.from(bytes);
    const consumer = relay.instructions.find((i) => i.opcode === "CALLM");
    // CALLM's fixed prefix count must land exactly at the producer's base.
    mutated[consumer.offset + 2]++;
    const changed = analyzeBytecode(mutated).functions.find((f) => f.id === relay.id);
    assert.equal(changed.instructions[consumer.pc].semantics, "unresolved");
  }
  statuses.push({ dialect, fixture: "open-tuples", supported: 6, partial: 1, unsupported: 0, incorrect: 0 });
  runtimeOracle(dialect, "open-tuples", [
    "local function check(expected, ...) assert(select('#', ...) == expected) end;",
    "local pass,emit,tail,relay,take,makeTable = fixture();",
    "local function producer(x) return x,nil,x+1 end;",
    "local function identity(...) return ... end;",
    "local function consumer(...) return select('#',...),select(3,...) end;",
    "check(3,pass(11,nil,13)); local a,b,c=pass(11,nil,13); assert(a==11 and b==nil and c==13); check(0,pass());",
    "check(4,emit(producer,7)); local p,x,y,z=emit(producer,7); assert(p=='prefix' and x==7 and y==nil and z==8);",
    "check(4,tail(identity,7,nil,8)); local p,x,y,z=tail(identity,7,nil,8); assert(p=='prefix' and x==7 and y==nil and z==8);",
    "check(2,relay(consumer,producer,7)); local n,last=relay(consumer,producer,7); assert(n==3 and last==8);",
    "check(2,take(11)); local a,b=take(11); assert(a==11 and b==nil);",
    "local t=makeTable(1,nil,3); assert(t[1]==1 and t[2]==nil and t[3]==3);",
  ].join(" "));
}

assert.throws(() => analyzeBytecode(Buffer.of(6, 3, 0, 0)), /Luau/);
statuses.push({
  dialect: "Luau", fixture: "unsupported-chunk-format",
  supported: 0, partial: 0, unsupported: 1, incorrect: 0,
});
const counts = Object.fromEntries(
  ["supported", "partial", "unsupported", "incorrect"].map((status) => [
    status,
    statuses.reduce((total, row) => total + row[status], 0),
  ]),
);
console.log(JSON.stringify({ counts, cases: statuses, checkedWithRuntime }, null, 2));
