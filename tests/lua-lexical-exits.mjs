// Reference VMs execute only locally compiled chunks from the two named fixtures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const compilerRoot = process.env.GHOST_LUA_COMPILERS;
assert(
  compilerRoot,
  "Set GHOST_LUA_COMPILERS to the six built reference source trees",
);
const fixtures = resolve("fixtures/lua-bytecode");
const baselineRoot = process.env.GHOST_BASELINE_ROOT;
const baseline =
  baselineRoot &&
  (
    await import(
      pathToFileURL(resolve(baselineRoot, "Sources/GhostLua/bytecode.mjs"))
    )
  ).analyzeBytecode;
const source = join(fixtures, "lexical-exits.lua");
const cleanup = join(fixtures, "cleanup-54.lua");
const sha = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const sourceHashes = [sha(source), sha(cleanup)];
const temp = mkdtempSync(join(tmpdir(), "ghost-lua-lexical-"));
const measurements = [];
const expected = [
  "42:11:18",
  "7:2",
  "4:true:10",
  "1=1,3=3,5=5",
  "2=2,4=4",
  "",
  "-2=-2",
  "93",
  "1:true:2",
];
const driver = `
local split, enumerate, pack, nest, pair = assert(loadfile(os.getenv("GHOST_LAB_CHUNK")))()
local a,b = split(7, 11)
local function record(a,b,c) print(tostring(a)..':'..tostring(b)..':'..tostring(c)) end
record(a(42),b(),a(18))
local f,g = split(-5,2)
print(f(7)..':'..g())
local function check(get,...) return select('#',...)+1, get()==5 and select(2,...)==nil, select(3,...) end
record(check(pack(5,8,nil,10)))
local function loop(low,hi,step)
  local t=enumerate(low,hi,step); local keys={}
  for k in pairs(t) do keys[#keys+1]=k end
  table.sort(keys)
  local values={}
  for i,k in ipairs(keys) do values[i]=k..'='..t[k]() end
  print(table.concat(values,','))
end
loop(1,6,2); loop(4,1,-2); loop(5,1,2); loop(-2,-2,1)
print(nest(93)()())
local first, second=pair(29)
record(select('#',pack(5)),first==29 and second==nil,select('#',pair()))
`;

// Interpret only the register/cell contract needed by this owned fixture.
// Numeric-for pairing is exercised with small finite integers. Actual VM
// opcode arithmetic beyond that test domain remains unresolved in Ghost.
const numericLoops = (fn) =>
  fn.cfg.nodes
    .filter((node) => node.numericLoop)
    .map((node) => node.numericLoop);

function replay(report) {
  const prototypes = new Map(report.functions.map((fn) => [fn.id, fn]));
  function closure(fn, inherited) {
    return (...args) => {
      const slots = args.slice(0, fn.parameters);
      const rest = args.slice(fn.parameters);
      const open = new Map();
      const tuples = new Map();
      const iterations = new Map();
      const cell = (slot) => {
        if (!open.has(slot)) open.set(slot, { value: slots[slot] });
        return open.get(slot);
      };
      const get = (index) =>
        open.has(index) ? open.get(index).value : slots[index];
      const set = (index, value) => {
        slots[index] = value;
        if (open.has(index)) open.get(index).value = value;
      };
      const close = (first) => {
        for (const [index, shared] of open)
          if (index >= first) {
            slots[index] = shared.value;
            open.delete(index);
          }
      };
      const inputs = (operand) => {
        if (operand.kind === "register") return [get(operand.index)];
        if (operand.kind === "register-range")
          return Array.from({ length: operand.count }, (_, j) =>
            get(operand.index + j),
          );
        if (operand.kind === "upvalue") return [inherited[operand.index].value];
        if (operand.kind === "open-range") {
          assert(tuples.has(operand.producerPc));
          return tuples.get(operand.producerPc);
        }
        throw Error("Unsupported test operand " + operand.kind);
      };
      let pc = 0,
        budget = 200;
      while (--budget > 0) {
        const i = fn.instructions[pc],
          op = i.ir;
        const loop = numericLoops(fn).find(
          (l) => l.initPc === pc || l.latchPc === pc,
        );
        if (loop) {
          const first = pc === loop.initPc;
          const step = get(loop.stepRegister),
            limit = get(loop.limitRegisterAtEntry);
          const index = first
            ? get(loop.initialRegister)
            : iterations.get(loop.initPc) + step;
          if (step > 0 ? index <= limit : index >= limit) {
            iterations.set(loop.initPc, index);
            set(loop.iterationRegister, index);
            pc = loop.bodyPc;
          } else pc = loop.exitPc;
          continue;
        }
        assert(
          op,
          "Unresolved operation at " + fn.id + ":" + pc + " " + i.opcode,
        );
        let values = [];
        switch (op.operation) {
          case "prepare-varargs":
            break;
          case "closure":
            values = [
              closure(
                prototypes.get(op.inputs[0].id),
                op.captures.map((c) =>
                  c.source.kind === "register"
                    ? cell(c.source.index)
                    : inherited[c.source.index],
                ),
              ),
            ];
            break;
          case "close-upvalues":
            close(op.fromRegister);
            break;
          case "read-varargs":
          case "read-open-varargs":
            values = rest;
            break;
          case "nil":
            break;
          case "new-table":
            values = [new Map()];
            break;
          case "set-index": {
            const [table, key, value] = op.inputs.flatMap(inputs);
            table.set(key, value);
            break;
          }
          case "copy":
          case "read-upvalue":
            values = op.inputs.flatMap(inputs);
            break;
          case "write-upvalue":
            inherited[op.outputs[0].index].value = op.inputs.flatMap(inputs)[0];
            break;
          case "return":
            if (op.closeFromRegister === 0) close(0);
            return op.inputs.flatMap(inputs);
          default:
            throw Error("Unimplemented fixture IR " + op.operation);
        }
        for (const target of op.outputs) {
          if (target.kind === "open-range") tuples.set(i.pc, values);
          else if (target.kind !== "upvalue")
            for (let j = 0; j < (target.count ?? 1); j++)
              set(target.index + j, values[j] ?? null);
        }
        assert.equal(i.successors.length, 1);
        pc = i.successors[0].target;
      }
      throw Error(
        "Closed fixture did not return within its instruction budget",
      );
    };
  }
  const [split, enumerate, pack, nest, pair] = closure(
    prototypes.get(report.info.root),
    [],
  )();
  const [a, b] = split(7, 11),
    [f, g] = split(-5, 2);
  const [get, ...tail] = pack(5, 8, null, 10);
  const record = (...values) => values.join(":");
  return [
    record(a(42)[0], b()[0], a(18)[0]),
    record(f(7)[0], g()[0]),
    record(tail.length + 1, get()[0] === 5 && tail[1] === null, tail[2]),
    ...[
      [1, 6, 2],
      [4, 1, -2],
      [5, 1, 2],
      [-2, -2, 1],
    ].map((bounds) => {
      const [table] = enumerate(...bounds);
      return [...table.keys()]
        .sort((a, b) => a - b)
        .map((key) => key + "=" + table.get(key)()[0])
        .join(",");
    }),
    String(nest(93)[0]()[0]()[0]),
    record(
      pack(5).length,
      pair(29)[0] === 29 && pair(29)[1] === null,
      pair().length,
    ),
  ];
}

function totals(report) {
  const counts = {
    modeled: 0,
    partial: 0,
    decodedWords: 0,
    modeledWords: 0,
    unresolvedWords: 0,
    auxiliaryWords: 0,
    opcodeCounts: {},
  };
  for (const fn of report.functions) {
    counts[fn.pseudocode.status]++;
    for (const i of fn.instructions) {
      counts.decodedWords++;
      counts.opcodeCounts[i.opcode] = (counts.opcodeCounts[i.opcode] ?? 0) + 1;
      if (i.auxiliary) counts.auxiliaryWords++;
      else if (i.semantics === "modeled") counts.modeledWords++;
      else counts.unresolvedWords++;
    }
  }
  return counts;
}

function verifyInstructionStreams(report, reference, jit) {
  // Compare each full sequence. Prototype order differs between luac and
  // LuaJIT listings; identical sibling streams still count separately.
  const headers = jit
    ? /^-- BYTECODE -- .+$/m
    : /^(?:main|function) <.+> \(\d+ instructions?\b.*$/m;
  const words = jit
    ? /^\d{4}\s+(?:=>\s+)?(\w+)/gm
    : /^\s+\d+\t\[[^\]]*\]\t(\w+)/gm;
  const expectedStreams = reference
    .trim()
    .split(headers)
    .slice(1)
    .map((section) =>
      Array.from(section.matchAll(words), (match) => match[1]).join(" "),
    )
    .sort();
  const actualStreams = report.functions
    .map((fn) =>
      fn.instructions
        .map((i) => {
          if (i.opcode === "CAPTURE")
            return i.opcodeNumber === 0 ? "MOVE" : "GETUPVAL";
          return i.opcode;
        })
        .join(" "),
    )
    .sort();
  assert.deepEqual(actualStreams, expectedStreams);
}

try {
  for (const name of [
    "lua-5.1.5",
    "lua-5.2.4",
    "lua-5.3.6",
    "lua-5.4.8",
    "LuaJIT-2.0",
    "LuaJIT-2.1",
  ]) {
    const jit = name.startsWith("LuaJIT");
    const src = join(compilerRoot, name, "src"),
      exe = join(src, jit ? "luajit" : "lua"),
      compiler = jit ? exe : join(src, "luac");
    const env = {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      LUA_PATH: join(src, "?.lua"),
    };
    const run = (path, args, extra = {}) =>
      execFileSync(path, args, {
        encoding: "utf8",
        timeout: 4000,
        env: { ...env, ...extra },
      });
    for (const stripped of [false, true]) {
      const chunk = join(
        temp,
        name + (stripped ? "-strip" : "-debug") + ".luac",
      );
      run(
        compiler,
        jit
          ? [stripped ? "-bs" : "-bg", source, chunk]
          : [...(stripped ? ["-s"] : []), "-o", chunk, source],
      );
      const bytes = readFileSync(chunk),
        report = analyzeBytecode(bytes);
      const disassembly = run(
        compiler,
        jit ? ["-bl", chunk] : ["-l", "-p", chunk],
      );
      verifyInstructionStreams(report, disassembly, jit);
      const observed = run(exe, [...(jit ? ["-joff"] : []), "-e", driver], {
        GHOST_LAB_CHUNK: chunk,
      })
        .trimEnd()
        .split("\n");
      assert.deepEqual(observed, expected);
      assert.deepEqual(report.diagnostics, []);
      assert.equal(report.info.stripped, stripped);
      assert.deepEqual(replay(report), expected);
      const loop = report.functions.find((fn) => numericLoops(fn).length);
      assert.deepEqual(
        loop.signature.parameters.map((p) => p.name),
        stripped ? [null, null, null] : ["low", "high", "step"],
      );
      assert(
        loop.signature.parameters.every(
          (p) =>
            p.nameOrigin === (stripped ? "synthetic-register" : "debug-local"),
        ),
      );
      const [descriptor] = numericLoops(loop);
      assert.equal(
        loop.instructions[descriptor.initPc].offset,
        descriptor.initOffset,
      );
      assert.equal(
        loop.instructions[descriptor.latchPc].offset,
        descriptor.latchOffset,
      );
      const site = loop.instructions.find((i) => i.ir?.operation === "closure");
      assert.equal(
        site.ir.captures[0].source.index,
        descriptor.iterationRegister,
      );
      assert.equal(
        site.ir.captures[0].local?.name,
        stripped ? undefined : "ordinal",
      );
      assert(
        loop.instructions.some(
          (i) =>
            i.ir?.operation === "close-upvalues" &&
            i.ir.fromRegister === descriptor.iterationRegister,
        ),
      );
      assert(report.functions.every((fn) => fn.nameOrigin === "synthetic"));
      const inherited = report.functions.find((fn) =>
        fn.upvalues.some(
          (u) => u.mode === "upvalue" && (!u.name || u.name === "anchor"),
        ),
      );
      assert(
        inherited?.upvalues.some(
          (u) =>
            u.nameOrigin === (stripped ? "synthetic-slot" : "debug-upvalue"),
        ),
      );
      const changed = Buffer.from(bytes),
        latch = loop.instructions[descriptor.latchPc];
      const shift = jit ? 8 : report.info.version === "5.4" ? 7 : 6;
      changed.writeUInt32LE(
        ((changed.readUInt32LE(latch.offset) & ~(255 << shift)) |
          ((latch.fields.a - 1) << shift)) >>>
          0,
        latch.offset,
      );
      assert(
        !numericLoops(
          analyzeBytecode(changed).functions.find((f) => f.id === loop.id),
        ).length,
      );
      if (jit) {
        const pack = report.functions.find((f) =>
          f.instructions.some((i) => i.opcode === "RETM"),
        );
        const ret = pack.instructions.find((i) => i.opcode === "RETM");
        assert.equal(
          pack.instructions[ret.pc - 1].ir.operation,
          "close-upvalues",
        );
        const target = pack.instructions[0];
        const jmp = pack.instructions[ret.pc - 1];
        const alternate = Buffer.from(bytes);
        alternate.writeUInt32LE(
          (jmp.opcodeNumber | ((32768 + ret.pc - target.pc - 1) << 16)) >>> 0,
          target.offset,
        );
        assert.equal(
          analyzeBytecode(alternate).functions.find((f) => f.id === pack.id)
            .instructions[ret.pc].semantics,
          "unresolved",
        );
      }
      if (report.info.version === "5.4") {
        const table = loop.instructions.find((i) => i.opcode === "NEWTABLE");
        const extra = loop.instructions[table.pc + 1];
        assert.equal(extra.opcode, "EXTRAARG");
        const corrupt = Buffer.from(bytes);
        corrupt.writeUInt32LE(0, extra.offset);
        const damaged = analyzeBytecode(corrupt).functions.find(
          (f) => f.id === loop.id,
        );
        assert.equal(damaged.instructions[table.pc].semantics, "unresolved");
        assert(!damaged.instructions[table.pc].ir);
        if (baseline)
          assert.equal(
            baseline(corrupt).functions.find((f) => f.id === loop.id)
              .instructions[table.pc].semantics,
            "modeled",
          );
        const pair = report.functions.find(
          (f) => f.variadic && f.parameters === 0 && f.parent,
        );
        const ret = pair.instructions.find(
          (i) => i.opcode === "RETURN" && i.fields.b === 3,
        );
        assert.equal(ret.ir.operation, "return");
        const alternate = Buffer.from(bytes);
        alternate[ret.offset + 3] = ret.fields.c + 1;
        const rejected = analyzeBytecode(alternate).functions.find(
          (f) => f.id === pair.id,
        ).instructions[ret.pc];
        assert.equal(rejected.semantics, "unresolved");
        if (baseline)
          assert.equal(
            baseline(alternate).functions.find((f) => f.id === pair.id)
              .instructions[ret.pc].semantics,
            "modeled",
          );
      }
      measurements.push({
        compiler: name,
        stripped,
        verifiedObservations: expected.length,
        sha256: sha(chunk),
        ...(baseline ? { baseline: totals(baseline(bytes)) } : {}),
        candidate: totals(report),
      });
    }
    if (name === "lua-5.4.8") {
      const chunk = join(temp, "cleanup.luac");
      run(compiler, ["-o", chunk, cleanup]);
      const report = analyzeBytecode(readFileSync(chunk));
      const closing = report.functions.find(
        (fn) => fn.frameEffects.mayRunCloseMetamethod,
      );
      assert(closing.instructions.some((i) => i.opcode === "CLOSE" && !i.ir));
      assert(
        closing.instructions.some(
          (i) => i.opcode === "RETURN" && i.fields.k && !i.ir,
        ),
      );
      const text = run(
        exe,
        [
          "-e",
          "local t={};local mt={__close=function() t[2]=7 end}; local f=assert(loadfile(os.getenv('GHOST_LAB_CHUNK')))(); print(f(t,mt),t[2])",
        ],
        { GHOST_LAB_CHUNK: chunk },
      );
      assert.equal(text.trim(), "2\t7");
    }
  }
  assert.deepEqual([sha(source), sha(cleanup)], sourceHashes);
  console.log(
    JSON.stringify(
      {
        matchedCompilerListings: measurements.length,
        referenceObservations: measurements.length * expected.length,
        irObservations: measurements.length * expected.length,
        dynamicCleanupGuard: 1,
        sourceHashes,
        measurements,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
