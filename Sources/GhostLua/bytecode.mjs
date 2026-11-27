import { Reader, maxChunkSize, readStock } from "./chunk-reader.mjs";
import { readJit } from "./jit-reader.mjs";
import { luaOpcodes, jitOpcodes } from "./opcodes.mjs";

const stockSignature = Buffer.from([0x1b, 0x4c, 0x75, 0x61]);
const jitSignature = Buffer.from([0x1b, 0x4c, 0x4a]);
const returns = new Set([
  "RETURN",
  "RETURN0",
  "RETURN1",
  "RET",
  "RET0",
  "RET1",
  "RETM",
  "TAILCALL",
  "CALLT",
  "CALLMT",
]);
const conditionals = new Set([
  "EQ",
  "LT",
  "LE",
  "EQK",
  "EQI",
  "LTI",
  "LEI",
  "GTI",
  "GEI",
  "TEST",
  "TESTSET",
]);
const arithmetic = new Map([
  ["ADD", "+"],
  ["SUB", "-"],
  ["MUL", "*"],
  ["DIV", "/"],
  ["IDIV", "//"],
  ["MOD", "%"],
  ["POW", "^"],
  ["BAND", "&"],
  ["BOR", "|"],
  ["BXOR", "~"],
  ["SHL", "<<"],
  ["SHR", ">>"],
]);
const event54 = new Map(
  [
    "ADD",
    "SUB",
    "MUL",
    "MOD",
    "POW",
    "DIV",
    "IDIV",
    "BAND",
    "BOR",
    "BXOR",
    "SHL",
    "SHR",
  ].map((m, i) => [m, 6 + i]),
);
const commutative = new Set(["ADD", "MUL", "BAND", "BOR", "BXOR"]);
const reg = (index) => ({ kind: "register", index });
const range = (index, count) => ({ kind: "register-range", index, count });
const registers = (index, count) =>
  count === 0 ? [] : [count === 1 ? reg(index) : range(index, count)];
const imm = (value) => ({ kind: "immediate", value });
const constant = (index, pool = null) => ({
  kind: "constant",
  index,
  ...(pool === null ? {} : { pool }),
});
const uv = (index) => ({ kind: "upvalue", index });
const rk = (index) => (index >= 256 ? constant(index - 256) : reg(index));

function decodeStock(fn, functions, version) {
  const modern = version === "5.4";
  const before52 = version === "5.1";
  const table = luaOpcodes[version];
  const instructions = [];
  for (const { word, pc, offset } of fn.words) {
    const op = word & (modern ? 127 : 63);
    const a = modern ? (word >>> 7) & 255 : (word >>> 6) & 255;
    const b = modern ? (word >>> 16) & 255 : word >>> 23;
    const c = modern ? word >>> 24 : (word >>> 14) & 511;
    const bx = word >>> (modern ? 15 : 14);
    const ax = word >>> (modern ? 7 : 6);
    const sbx = bx - (modern ? 65535 : 131071);
    const k = modern ? (word >>> 15) & 1 : 0;
    const m = table[op] ?? "UNKNOWN";
    instructions.push({
      pc,
      offset,
      raw: word.toString(16).padStart(8, "0"),
      opcode: m,
      opcodeNumber: op,
      fields: { a, b, c, bx, sbx, ax, ...(modern ? { k } : {}) },
      line: fn.lines[pc] ?? null,
      operands: [],
      successors: [],
      semantics: "unresolved",
    });
  }
  let skip = 0;
  let previous = null;
  for (const i of instructions) {
    const {
      pc,
      opcode: m,
      fields: { a, b, c, bx, sbx, ax, k },
    } = i;
    const next = pc + 1;
    const edge = (target, kind = "next") => ({ target, kind });
    if (skip > 0) {
      i.opcode = previous.opcode === "CLOSURE" ? "CAPTURE" : "EXTRAARG";
      i.auxiliary = true;
      i.semantics = "data";
      if (previous.opcode === "CLOSURE") {
        i.operands =
          i.opcodeNumber === 0
            ? [reg(b)]
            : i.opcodeNumber === 4
              ? [uv(b)]
              : [imm(i.opcodeNumber), imm(b)];
        if (i.opcodeNumber === 0 || i.opcodeNumber === 4) {
          const child = functions.get(fn.children[previous.fields.bx]);
          const slot = child.upvalues.length - skip;
          Object.assign(child.upvalues[slot], {
            mode: i.opcodeNumber === 0 ? "stack" : "upvalue",
            slot: b,
            capturePc: pc,
          });
        } else i.semantics = "unresolved";
      } else {
        i.operands = [imm(before52 ? Number.parseInt(i.raw, 16) : ax)];
        if (!before52 && table[i.opcodeNumber] !== "EXTRAARG")
          i.semantics = "unresolved";
      }
      skip--;
      continue;
    }
    const set = (operands, ir) => {
      i.operands = operands;
      if (ir) {
        i.ir = ir;
        i.semantics = "modeled";
      }
    };
    const assignment = (source, operator = "copy") => ({
      operation: operator,
      outputs: [reg(a)],
      inputs: source,
    });
    if (m === "MOVE") set([reg(a), reg(b)], assignment([reg(b)]));
    else if (m === "LOADI" || m === "LOADF") {
      set(
        [reg(a), imm(sbx)],
        assignment([imm(sbx)], m === "LOADI" ? "integer" : "float"),
      );
    } else if (m === "LOADK" || m === "LOADKX") {
      const arg = m === "LOADK" ? bx : instructions[next]?.fields.ax;
      set(
        [reg(a), constant(arg ?? -1)],
        assignment([constant(arg ?? -1)], "constant"),
      );
      skip = m === "LOADKX" ? 1 : 0;
    } else if (
      m === "LOADBOOL" ||
      ["LOADFALSE", "LOADTRUE", "LFALSESKIP"].includes(m)
    ) {
      const value = m === "LOADBOOL" ? b !== 0 : m === "LOADTRUE";
      set([reg(a), imm(value)], assignment([imm(value)], "boolean"));
    } else if (m === "LOADNIL") {
      const end = before52 ? b : a + b;
      if (end >= a && end < fn.maxStack) {
        const outputs = registers(a, end - a + 1);
        set([reg(a), reg(end)], { operation: "nil", outputs, inputs: [] });
      }
    } else if (m === "CLOSURE") {
      const child = functions.get(fn.children[bx]);
      if (child) {
        const proto = { kind: "prototype", id: child.id };
        set([reg(a), proto], assignment([proto], "closure"));
        if (before52) skip = child.upvalues.length;
      } else set([reg(a), { kind: "prototype", id: null, index: bx }]);
    } else if (m === "GETUPVAL")
      set([reg(a), uv(b)], assignment([uv(b)], "read-upvalue"));
    else if (m === "SETUPVAL")
      set([reg(a), uv(b)], {
        operation: "write-upvalue",
        inputs: [reg(a)],
        outputs: [uv(b)],
      });
    else if (["EQ", "LT", "LE"].includes(m)) {
      const inputs = modern ? [reg(a), reg(b)] : [rk(b), rk(c)];
      const accept = modern ? k !== 0 : a !== 0;
      set([...inputs, imm(accept)], {
        operation: "compare-and-skip",
        relation: m.toLowerCase(),
        accept,
        inputs,
        outputs: [],
      });
    } else if (m === "TEST") {
      const inputs = [reg(a)];
      const accept = (modern ? k : c) !== 0;
      set([...inputs, imm(accept)], {
        operation: "test-and-skip",
        accept,
        inputs,
        outputs: [],
      });
    } else if (m === "GETGLOBAL" || m === "SETGLOBAL") {
      const table = { kind: "environment" },
        key = constant(bx);
      set(
        [reg(a), key],
        m === "GETGLOBAL"
          ? assignment([table, key], "index")
          : {
              operation: "set-index",
              inputs: [table, key, reg(a)],
              outputs: [],
            },
      );
    } else if (["GETTABUP", "GETTABLE", "GETFIELD", "GETI"].includes(m)) {
      const table = m === "GETTABUP" ? uv(b) : reg(b);
      const key = modern
        ? m === "GETI"
          ? imm(c)
          : m === "GETTABLE"
            ? reg(c)
            : constant(c)
        : rk(c);
      set([reg(a), table, key], assignment([table, key], "index"));
    } else if (["SETTABUP", "SETTABLE", "SETFIELD", "SETI"].includes(m)) {
      const table = m === "SETTABUP" ? uv(a) : reg(a);
      const key = modern
        ? m === "SETI"
          ? imm(b)
          : m === "SETTABLE"
            ? reg(b)
            : constant(b)
        : rk(b);
      const value = modern ? (k ? constant(c) : reg(c)) : rk(c);
      set([table, key, value], {
        operation: "set-index",
        inputs: [table, key, value],
        outputs: [],
      });
    } else if (m === "EQK" || m === "MMBINK")
      set([reg(a), constant(b), imm(m === "EQK" ? k : c)]);
    else if (m === "SELF")
      set([
        reg(a),
        reg(b),
        modern && k ? constant(c) : modern ? reg(c) : rk(c),
      ]);
    else if (m === "NEWTABLE")
      set([reg(a), imm(b), imm(c)], assignment([], "new-table"));
    else if (
      arithmetic.has(m) ||
      (modern && m.endsWith("K") && arithmetic.has(m.slice(0, -1)))
    ) {
      const base = m.endsWith("K") ? m.slice(0, -1) : m;
      const inputs = modern
        ? [reg(b), m.endsWith("K") ? constant(c) : reg(c)]
        : [rk(b), rk(c)];
      if (modern) {
        const fallback = instructions[next];
        const inline = !m.endsWith("K");
        const f = fallback?.fields;
        const canonical =
          fallback?.opcode === (inline ? "MMBIN" : "MMBINK") &&
          f.a === b &&
          f.b === c &&
          f.c === event54.get(base) &&
          (inline || f.k === 0 || commutative.has(base));
        if (canonical) {
          const parameters =
            !inline && f.k === 1 ? inputs.slice().reverse() : inputs;
          set([reg(a), ...inputs], {
            ...assignment(parameters, base.toLowerCase()),
            fallbackPc: next,
          });
          fallback.fallbackOf = pc;
        } else set([reg(a), ...inputs]);
      } else set([reg(a), ...inputs], assignment(inputs, base.toLowerCase()));
    } else if (m === "ADDI" || m === "SHRI" || m === "SHLI") {
      const inputs = [reg(b), imm(c - 127)];
      const fallback = instructions[next];
      const f = fallback?.fields;
      if (
        m === "ADDI" &&
        fallback?.opcode === "MMBINI" &&
        f.a === b &&
        f.b === c &&
        f.c === event54.get("ADD")
      ) {
        const parameters = f.k === 1 ? inputs.slice().reverse() : inputs;
        set([reg(a), ...inputs], {
          ...assignment(parameters, "add"),
          fallbackPc: next,
        });
        fallback.fallbackOf = pc;
      } else set([reg(a), ...inputs]);
    } else if (m === "CALL") {
      // A zero count uses the runtime stack top. Only model fixed slots.
      if (b > 0 && c > 0 && a + Math.max(b, c - 1) <= fn.maxStack) {
        const inputs = [reg(a), ...registers(a + 1, b - 1)];
        const outputs = registers(a, c - 1);
        set([...inputs, ...outputs], {
          operation: "call",
          inputs,
          outputs,
          argumentCount: b - 1,
          resultCount: c - 1,
        });
      }
    } else if (m === "TAILCALL") {
      const continuation = instructions[next];
      // In 5.1–5.3 a native callee may continue through the open RETURN.
      // Lua 5.4 instead records variadic frame correction in C.
      const compatibleFrame = modern
        ? !k && c === (fn.variadic ? fn.parameters + 1 : 0)
        : c === 0 &&
          continuation?.opcode === "RETURN" &&
          continuation.fields.a === a &&
          continuation.fields.b === 0 &&
          continuation.fields.c === 0;
      if (b > 0 && a + b <= fn.maxStack && compatibleFrame) {
        const inputs = [reg(a), ...registers(a + 1, b - 1)];
        set(inputs, {
          operation: "tail-call",
          inputs,
          outputs: [],
          argumentCount: b - 1,
          resultMode: "all",
        });
      }
    } else if (m === "VARARG") {
      const count = (modern ? c : b) - 1;
      if (
        fn.variadic &&
        count >= 0 &&
        a < fn.maxStack &&
        a + count <= fn.maxStack
      ) {
        const outputs = registers(a, count);
        set([...outputs, imm(count)], {
          operation: "read-varargs",
          inputs: [],
          outputs,
          count,
          missing: "nil",
        });
      }
    } else if (
      m === "VARARGPREP" &&
      modern &&
      pc === 0 &&
      fn.variadic &&
      a === fn.parameters
    )
      set([imm(a)], {
        operation: "prepare-varargs",
        inputs: [imm(a)],
        outputs: [],
      });
    else if (m === "SETLIST" && modern) {
      const extra = instructions[next];
      if (
        b > 0 &&
        a + b < fn.maxStack &&
        (!k || extra?.opcode === "EXTRAARG")
      ) {
        const start = c + 1 + (k ? extra.fields.ax * 256 : 0);
        if (start + b - 1 <= 0xffffffff) {
          const inputs = [reg(a), ...registers(a + 1, b)];
          set([...inputs, imm(start)], {
            operation: "set-array-prefix",
            inputs,
            outputs: [],
            start,
            count: b,
          });
        }
      }
    } else if (m === "RETURN0")
      set([], { operation: "return", inputs: [], outputs: [] });
    else if (m === "RETURN" || m === "RETURN1") {
      const count = m === "RETURN1" ? 1 : b - 1;
      if (count >= 0 && a + count <= fn.maxStack && (!modern || !k)) {
        const inputs = registers(a, count);
        set(inputs, { operation: "return", inputs, outputs: [] });
      }
    } else if (m === "EXTRAARG") i.auxiliary = true;
    if (i.operands.length === 0 && i.semantics === "unresolved")
      i.operands = [imm(a), imm(b), imm(c), ...(modern ? [imm(k)] : [])];

    if (m === "NEWTABLE" && modern) skip = 1;
    if (m === "SETLIST" && (modern ? k : c === 0)) skip = 1;
    if (
      m === "CALL" ||
      m === "TAILCALL" ||
      m === "TFORCALL" ||
      (before52 && m === "TFORLOOP")
    ) {
      i.call = { register: a, kind: m === "TAILCALL" ? "tail" : "call" };
    }
    if (m === "UNKNOWN" || i.auxiliary || returns.has(m)) i.successors = [];
    else if (m === "JMP") {
      const target = next + (modern ? ax - 16777215 : sbx);
      i.successors = [edge(target, "jump")];
      i.operands = [imm(target)];
      if (modern || before52 || a === 0) i.semantics = "modeled";
      else i.operands.push(reg(a - 1));
    } else if (m === "FORPREP" && modern)
      i.successors = [edge(next, "body"), edge(next + bx + 1, "skip-loop")];
    else if (m === "FORPREP" || m === "TFORPREP")
      i.successors = [edge(next + (modern ? bx : sbx), "loop-init")];
    else if (m === "FORLOOP" || (m === "TFORLOOP" && !before52))
      i.successors = [
        edge(next + (modern ? -bx : sbx), "loop-back"),
        edge(next, "loop-exit"),
      ];
    else if (conditionals.has(m) || (before52 && m === "TFORLOOP"))
      i.successors = [edge(next, "execute-next"), edge(next + 1, "skip-next")];
    else if (m === "LFALSESKIP" || (m === "LOADBOOL" && c !== 0))
      i.successors = [edge(next + 1, "skip-next")];
    else if (
      modern &&
      (arithmetic.has(m) ||
        /^(?:ADD|SUB|MUL|DIV|IDIV|MOD|POW|BAND|BOR|BXOR|SHR|SHL)[KI]$/.test(m))
    ) {
      if (/^MMBIN/.test(instructions[next]?.opcode ?? "")) {
        i.successors = [edge(next, "metamethod"), edge(next + 1, "fast-path")];
      } else i.missingFallback = true;
    } else i.successors = [edge(next + skip)];
    previous = i;
  }
  if (skip) previous.truncatedAuxiliary = true;
  return instructions;
}

function decodeJit(fn, formatVersion, flags) {
  const table = jitOpcodes[formatVersion];
  return fn.words.map(({ word, pc, offset }) => {
    const op = word & 255;
    const mappedOp =
      formatVersion === 2 &&
      !(flags & 16) &&
      op >= table.findIndex((v) => v[0] === "BNOT")
        ? op + 7
        : op;
    const [m, ma, mb, mc] = table[mappedOp] ?? ["UNKNOWN", "___", "___", "___"];
    const a = (word >>> 8) & 255,
      b = word >>> 24,
      c = (word >>> 16) & 255,
      d = word >>> 16;
    function operand(mode, value) {
      if (["var", "dst", "base", "rbase"].includes(mode)) return reg(value);
      if (mode === "uv") return uv(value);
      if (mode === "num") return constant(value, "numeric");
      if (["str", "tab", "func", "cdata"].includes(mode))
        return constant(value, "gc");
      if (mode === "jump")
        return { kind: "target", value: pc + 1 + value - 32768 };
      if (mode === "lits") return imm(value < 32768 ? value : value - 65536);
      return imm(value);
    }
    const operands = [
      [ma, a],
      [mb, b],
      [mc, mb === "___" ? d : c],
    ]
      .filter(([mode]) => mode !== "___")
      .map(([mode, value]) => operand(mode, value));
    const edge = (target, kind = "next") => ({ target, kind });
    const next = pc + 1;
    let successors;
    if (
      returns.has(m) ||
      m === "UNKNOWN" ||
      /^(?:JFORL|JITERL|JLOOP|JFUNCF|JFUNCV)$/.test(m)
    )
      successors = [];
    else if (/^IS(?:LT|GE|LE|GT|EQ|NE|T|F|NUM|TYPE)/.test(m))
      successors = [edge(next, "execute-next"), edge(next + 1, "skip-next")];
    else if (["JMP", "UCLO", "ISNEXT"].includes(m))
      successors = [edge(next + d - 32768, "jump")];
    else if (/^(?:J?FORI|I?FORL|I?ITERL)$/.test(m))
      successors = [edge(next, "fallthrough"), edge(next + d - 32768, "loop")];
    else successors = [edge(next)];
    const i = {
      pc,
      offset,
      raw: word.toString(16).padStart(8, "0"),
      opcode: m,
      opcodeNumber: op,
      operands,
      fields: { a, b, c, d },
      line: fn.lines[pc] ?? null,
      successors,
      semantics: "unresolved",
    };
    const assignment = (operation, inputs) => {
      i.ir = { operation, inputs, outputs: [reg(a)] };
      i.semantics = "modeled";
    };
    if (m === "MOV") assignment("copy", [reg(d)]);
    if (m === "KSHORT") assignment("integer", [operands.at(-1)]);
    if (m === "KSTR" || m === "KNUM") assignment("constant", [operands.at(-1)]);
    if (m === "KPRI" && d <= 2)
      assignment(d === 0 ? "nil" : "boolean", d === 0 ? [] : [imm(d === 2)]);
    if (m === "UGET") assignment("read-upvalue", [uv(d)]);
    if (m === "FNEW") {
      const child = fn.constants[d];
      if (child?.type === "prototype")
        assignment("closure", [{ kind: "prototype", id: child.value }]);
    }
    if (
      m === "RET0" ||
      m === "RET1" ||
      (m === "RET" && d > 0 && a + d - 1 <= fn.maxStack)
    ) {
      const count = m === "RET0" ? 0 : m === "RET1" ? 1 : d - 1;
      i.ir = { operation: "return", inputs: registers(a, count), outputs: [] };
      i.semantics = "modeled";
    }
    if (/^(?:ADD|SUB|MUL|DIV|MOD)(?:VN|NV|VV)$/.test(m) || m === "POW") {
      const inputs = operands.slice(1);
      if (m.endsWith("NV")) inputs.reverse();
      assignment(m.slice(0, 3).toLowerCase(), inputs);
    }
    if (m === "USETV") {
      i.ir = { operation: "write-upvalue", inputs: [reg(d)], outputs: [uv(a)] };
      i.semantics = "modeled";
    }
    if (/^CALL/.test(m))
      i.call = { register: a, kind: /^CALLM?T$/.test(m) ? "tail" : "call" };
    if (m === "JMP") i.semantics = "modeled";
    return i;
  });
}

function cfg(instructions, diagnostic) {
  const active = instructions.filter((i) => !i.auxiliary);
  const indexed = new Map(active.map((i) => [i.pc, i]));
  const leaders = new Set(active.length ? [active[0].pc] : []);
  for (let n = 0; n < active.length; n++) {
    const i = active[n];
    const following = active[n + 1]?.pc;
    i.successors = i.successors.filter(({ target }) => {
      if (indexed.has(target)) return true;
      diagnostic(
        i,
        "control target " + target + " is outside the instruction stream",
      );
      return false;
    });
    if (
      i.successors.length === 1 &&
      i.successors[0].kind === "next" &&
      i.successors[0].target === following
    )
      continue;
    if (following !== undefined) leaders.add(following);
    for (const { target } of i.successors) leaders.add(target);
  }
  const nodes = [];
  let block;
  for (const i of active) {
    if (leaders.has(i.pc)) {
      block = {
        id: "b" + i.pc,
        startPc: i.pc,
        endPc: i.pc + 1,
        instructionCount: 0,
        reachable: false,
      };
      nodes.push(block);
    }
    i.block = block.id;
    block.endPc = i.pc + 1;
    block.instructionCount++;
  }
  const edges = nodes.flatMap((node) =>
    indexed.get(node.endPc - 1).successors.map((e) => ({
      from: node.id,
      to: indexed.get(e.target).block,
      kind: e.kind,
    })),
  );
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const outgoing = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) outgoing.get(edge.from).push(edge.to);
  const stack = nodes[0] ? [nodes[0].id] : [];
  while (stack.length > 0) {
    const node = byId.get(stack.pop());
    if (node.reachable) continue;
    node.reachable = true;
    stack.push(...outgoing.get(node.id));
  }
  return { entry: nodes[0]?.id ?? null, nodes, edges };
}

const fmt = (x) => {
  if (x.kind === "register") return "R" + x.index;
  if (x.kind === "register-range")
    return "R" + x.index + "..R" + (x.index + x.count - 1);
  if (x.kind === "environment") return "ENV";
  if (x.kind === "upvalue") return "U" + x.index;
  if (x.kind === "constant")
    return (
      (x.pool === "gc" ? "KGC" : x.pool === "numeric" ? "KNUM" : "K") + x.index
    );
  if (x.kind === "prototype") return x.id ?? "?prototype";
  return String(x.value);
};

function listing(instructions) {
  const lines = [];
  let partial = false;
  for (const i of instructions) {
    const { opcode, pc, offset, line, ir } = i;
    if (i.auxiliary) continue;
    const address = "0x" + offset.toString(16);
    let text;
    if (
      opcode === "JMP" &&
      i.semantics === "modeled" &&
      i.successors.length === 1
    )
      text = "goto L" + i.successors[0].target;
    else if (i.fallbackOf !== undefined)
      text = "[runtime metamethod fallback for L" + i.fallbackOf + "]";
    else if (ir) {
      const output = ir.outputs.map(fmt).join(", ");
      const input = ir.inputs.map(fmt);
      if (ir.operation === "return")
        text = "return" + (input.length ? " " + input.join(", ") : "");
      else if (ir.operation === "tail-call")
        text =
          "return " +
          input[0] +
          "(" +
          input.slice(1).join(", ") +
          ")" +
          " [tail call, all results]";
      else if (ir.operation === "call") {
        const args = input.slice(1).join(", ");
        const call = input[0] + "(" + args + ")";
        text =
          ir.resultCount === 0
            ? call + " [discard results]"
            : output + " = " + call;
      } else if (ir.operation === "read-varargs") {
        text =
          ir.count === 0
            ? "[discard varargs]"
            : output + " = take " + ir.count + " vararg values (pad with nil)";
      } else if (ir.operation === "prepare-varargs")
        text = "[adjust variadic frame, " + input[0] + " fixed parameters]";
      else if (ir.operation === "set-array-prefix")
        text =
          "raw array write " +
          input[0] +
          "[" +
          ir.start +
          ".." +
          (ir.start + ir.count - 1) +
          "] = " +
          input[1];
      else if (ir.operation === "new-table") text = output + " = {}";
      else if (ir.operation === "index")
        text = output + " = " + input[0] + "[" + input[1] + "]";
      else if (ir.operation === "set-index")
        text = input[0] + "[" + input[1] + "] = " + input[2];
      else if (ir.operation === "closure")
        text = output + " = closure(" + input[0] + ")";
      else if (ir.operation === "nil")
        text =
          output +
          " = nil" +
          (ir.outputs[0].kind === "register-range" ? " (each)" : "");
      else if (
        ir.operation === "compare-and-skip" ||
        ir.operation === "test-and-skip"
      ) {
        const relation = { eq: "==", lt: "<", le: "<=" }[ir.relation];
        const predicate = relation
          ? "(" + input.join(" " + relation + " ") + ")"
          : "truthy(" + input[0] + ")";
        text =
          "if " +
          predicate +
          " == " +
          ir.accept +
          " then goto L" +
          (pc + 1) +
          " else goto L" +
          (pc + 2);
      } else if (ir.operation === "float")
        text = output + " = " + input[0] + ".0";
      else if (arithmetic.has(ir.operation.toUpperCase()))
        text =
          output +
          " = " +
          input.join(" " + arithmetic.get(ir.operation.toUpperCase()) + " ");
      else text = output + " = " + input[0];
      if (i.successors.length === 1 && i.successors[0].kind === "skip-next")
        text += "; goto L" + i.successors[0].target;
    } else {
      partial = true;
      const jumps = i.successors
        .filter((e) => e.kind !== "next")
        .map((e) => e.kind + " L" + e.target);
      text =
        "[unresolved " +
        opcode +
        " " +
        i.operands.map(fmt).join(", ") +
        "]" +
        (jumps.length ? " → " + jumps.join(" or ") : "");
    }
    lines.push({ pc, offset, address, line, text: "L" + pc + "  " + text });
  }
  return { status: partial ? "partial" : "modeled", lines };
}

export function analyzeBytecode(bytes) {
  const reader = new Reader(Buffer.isBuffer(bytes) ? bytes : Buffer.alloc(0));
  reader.check(
    Buffer.isBuffer(bytes) && bytes.length <= maxChunkSize,
    "expected a bounded bytecode buffer",
  );
  const stock = bytes.subarray(0, 4).equals(stockSignature);
  const jit = bytes.subarray(0, 3).equals(jitSignature);
  if (!stock && !jit) {
    throw new Error(
      "Unknown Lua chunk signature. Raw Luau bytecode has no fixed Lua signature and is unsupported.",
    );
  }
  reader.take(stock ? 4 : 3);
  const tag = reader.byte();
  const version = stock
    ? { 0x51: "5.1", 0x52: "5.2", 0x53: "5.3", 0x54: "5.4" }[tag]
    : { 1: "LuaJIT 2.0", 2: "LuaJIT 2.1" }[tag];
  reader.check(
    version !== undefined,
    "unsupported chunk version 0x" + tag.toString(16),
  );
  const result = stock ? readStock(reader, version) : readJit(reader, tag);
  reader.check(
    reader.offset === reader.limit,
    "trailing bytes after the chunk",
  );
  const functions = new Map(result.functions.map((fn) => [fn.id, fn]));
  const diagnostics = [];
  const xrefs = [];
  const callGraph = [];
  for (const fn of result.functions) {
    const diagnostic = (i, message) => {
      if (diagnostics.length < 128)
        diagnostics.push({
          function: fn.id,
          offset: i.offset,
          pc: i.pc,
          message,
        });
    };
    fn.instructions = stock
      ? decodeStock(fn, functions, version)
      : decodeJit(fn, tag, result.flags);
    const constants = new Set(fn.constants.map((k) => k.id));
    for (const i of fn.instructions) {
      if (i.opcode === "UNKNOWN")
        diagnostic(i, "unknown opcode " + i.opcodeNumber);
      if (i.missingFallback)
        diagnostic(i, "arithmetic missing its metamethod fallback");
      if (
        i.truncatedAuxiliary ||
        (i.auxiliary && i.semantics === "unresolved")
      ) {
        diagnostic(i, "invalid or missing auxiliary instruction");
        i.ir = null;
        i.semantics = "unresolved";
      }
      for (const operand of i.operands) {
        if (operand.kind === "constant") {
          const id =
            (operand.pool === "gc"
              ? "gc"
              : operand.pool === "numeric"
                ? "num"
                : "k") + operand.index;
          if (constants.has(id))
            xrefs.push({
              function: fn.id,
              pc: i.pc,
              offset: i.offset,
              kind: "constant",
              target: id,
            });
          else {
            diagnostic(i, "constant " + id + " is outside its pool");
            i.ir = null;
            i.semantics = "unresolved";
          }
        } else if (operand.kind === "upvalue") {
          if (operand.index < fn.upvalues.length)
            xrefs.push({
              function: fn.id,
              pc: i.pc,
              offset: i.offset,
              kind: "upvalue",
              target: "u" + operand.index,
            });
          else {
            diagnostic(i, "upvalue index outside its pool");
            i.ir = null;
            i.semantics = "unresolved";
          }
        } else if (operand.kind === "prototype" && operand.id === null) {
          diagnostic(i, "closure references an absent child prototype");
        } else if (
          (operand.kind === "register" || operand.kind === "register-range") &&
          operand.index + (operand.count ?? 1) > fn.maxStack
        ) {
          diagnostic(i, "register index exceeds function frame");
          i.ir = null;
          i.semantics = "unresolved";
        }
      }
    }
    fn.cfg = cfg(fn.instructions, (i, message) => {
      diagnostic(i, message);
      i.ir = null;
      i.semantics = "unresolved";
    });
    fn.pseudocode = listing(fn.instructions);
    const known = new Map();
    let activeBlock = null;
    for (const i of fn.instructions) {
      if (i.auxiliary) continue;
      if (activeBlock !== i.block) {
        activeBlock = i.block;
        known.clear();
      }
      if (i.call) {
        callGraph.push({
          from: fn.id,
          to: known.get(i.call.register) ?? null,
          pc: i.pc,
          offset: i.offset,
          register: i.call.register,
          kind: i.call.kind,
          confidence: known.has(i.call.register) ? "block-local" : "unresolved",
        });
        known.clear();
      } else if (i.ir?.operation === "closure") {
        const id = i.ir.inputs[0].id;
        known.set(i.ir.outputs[0].index, id);
        xrefs.push({
          function: fn.id,
          pc: i.pc,
          offset: i.offset,
          kind: "closure",
          target: id,
        });
      } else if (i.ir?.operation === "copy") {
        const target = known.get(i.ir.inputs[0].index);
        if (target) known.set(i.ir.outputs[0].index, target);
        else known.delete(i.ir.outputs[0].index);
      } else if (
        i.ir &&
        ["integer", "float", "constant", "boolean", "nil"].includes(
          i.ir.operation,
        )
      ) {
        for (const output of i.ir.outputs) {
          if (output.kind === "register-range") {
            for (const index of known.keys()) {
              if (index >= output.index && index < output.index + output.count)
                known.delete(index);
            }
          } else known.delete(output.index);
        }
      } else known.clear();
    }
    delete fn.words;
    delete fn.lines;
  }
  return {
    info: {
      kind: "bytecode",
      version,
      status: diagnostics.length ? "partial" : "analyzed",
      root: result.root,
      endianness: result.endian,
      stripped:
        result.stripped ??
        result.functions.every((fn) =>
          fn.instructions.every((i) => i.line === null),
        ),
      prototypeCount: result.functions.length,
      size: bytes.length,
      limits: [
        "Register pseudocode is partial. Unmodeled operations remain visible.",
        "Call targets are tracked only within one basic block.",
      ],
    },
    functions: result.functions,
    diagnostics,
    callGraph,
    xrefs,
  };
}
