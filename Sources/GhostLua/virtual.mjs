import { createHash } from "node:crypto";
import luaparse from "luaparse";
import { virtualOpcodes } from "./virtual-opcodes.mjs";

import { capturedCalls } from "./virtual-calls.mjs";
import { identifyXorBindings } from "./virtual-xor.mjs";

const wrapperDigest =
  "ea7900372a9cbf0a9bf41a2eca033a37229e1caa885d595abda0a46b610c07de";
// Only the line-sensitive startup warning is specific to this audited payload.
const resolverDigest =
  "c4693155e9335acdb9fd0349627549c71a12d01e13b480dacc23b3688826f107";
const digest = (data) => createHash("sha256").update(data).digest("hex");
function requireFormat(condition, message) {
  if (!condition) throw Error(message);
}

function unpack(encoded) {
  requireFormat(
    encoded.length % 2 === 0 && encoded.length <= 2 ** 21,
    "invalid packed length",
  );
  const bytes = Buffer.alloc(Math.min(2 ** 21, encoded.length * 5));
  let repeat = 1,
    offset = 0,
    pending = false;
  for (let i = 0; i < encoded.length; i += 2) {
    const pair = encoded.slice(i, i + 2);
    if (/^[0-9]O$/.test(pair)) {
      requireFormat(!pending, "consecutive repeat markers");
      repeat = Number(pair[0]);
      pending = true;
    } else {
      requireFormat(
        /^[0-9a-f]{2}$/i.test(pair) && offset + repeat <= bytes.length,
        "invalid packed byte",
      );
      bytes.fill(parseInt(pair, 16), offset, offset + repeat);
      offset += repeat;
      repeat = 1;
      pending = false;
    }
  }
  requireFormat(!pending, "dangling repeat marker");
  return bytes.subarray(0, offset);
}

function decode(bytes, firstId) {
  let offset = 0,
    totalRecords = 0,
    totalConstants = 0;
  const functions = [];
  function take(n) {
    requireFormat(n <= bytes.length - offset, "truncated prototype");
    const start = offset;
    offset += n;
    return start;
  }
  const byte = () => bytes[take(1)];
  const short = () => bytes.readUInt16LE(take(2));
  const word = () => bytes.readUInt32LE(take(4));
  function prototype(parent, path, depth) {
    requireFormat(depth < 64 && functions.length < 2048, "prototype limit");
    const id = "f" + (firstId + functions.length);
    const f = {
      id,
      parent,
      name: "vm." + path,
      kind: "virtual-prototype",
      constants: [],
      children: [],
      instructions: [],
    };
    functions.push(f);
    const count = word();
    totalConstants += count;
    requireFormat(totalConstants <= 32768, "constant limit");
    for (let i = 0; i < count; i++) {
      const start = offset,
        tag = byte();
      requireFormat(tag <= 3, "unknown constant tag");
      let value = null;
      if (tag === 1) value = Boolean(byte());
      if (tag === 2) {
        value = bytes.readDoubleLE(take(8));
        requireFormat(
          Number.isFinite(value) && !Object.is(value, -0),
          "unsupported floating constant",
        );
      }
      if (tag === 3) {
        const n = word();
        value = bytes.toString("latin1", take(n), offset);
      }
      f.constants.push({
        id: i + 1,
        kind: ["nil", "boolean", "number", "string"][tag],
        value,
        offset: start,
      });
    }
    f.parameters = Array.from({ length: byte() }, (_, i) => "r" + i);
    const size = word();
    totalRecords += size;
    requireFormat(size > 0 && totalRecords <= 32768, "instruction count limit");
    for (let pc = 1; pc <= size; pc++) {
      const start = offset,
        header = byte(),
        mode = (header >> 1) & 3;
      requireFormat(!(header & 193), "unsupported descriptor bits");
      const opcode = short(),
        operands = [
          short(),
          mode === 0 ? short() : word() - (mode >= 2 ? 65536 : 0),
        ];
      if (mode === 0 || mode === 3) operands.push(short());
      requireFormat(virtualOpcodes.has(opcode), "unknown opcode");
      const mask = header >> 3;
      requireFormat(mask < 1 << operands.length, "missing constant operand");
      operands.forEach((v, i) => {
        if (mask & (1 << i))
          requireFormat(v > 0 && v <= count, "invalid constant index");
      });
      f.instructions.push({
        pc,
        opcode,
        operands,
        constantMask: mask,
        offset: start,
        endOffset: offset,
      });
    }
    const children = word();
    for (let i = 0; i < children; i++)
      f.children.push(prototype(id, path + "." + i, depth + 1));
    return id;
  }
  prototype(null, "main", 0);
  requireFormat(offset === bytes.length, "unconsumed payload bytes");
  return { functions, totalRecords };
}

const literal = (v) =>
  typeof v === "string"
    ? '"' +
      v.replace(
        /[^ -!#-\[\]-~]/g,
        (c) => "\\" + String(c.charCodeAt(0)).padStart(3, "0"),
      ) +
      '"'
    : v === null
      ? "nil"
      : String(v);
function recover(f, xorSlots, limits, fieldRefs, pending, knownClosures) {
  const records = f.instructions,
    edges = new Map(),
    leaders = new Set([1]),
    captures = new Map();
  const values = (i) =>
    i.operands.map((x, k) =>
      i.constantMask & (1 << k) ? f.constants[x - 1].value : x,
    );
  for (const i of records) {
    if (i.descriptor) continue;
    const [a, b, c] = values(i),
      { text, kind } = virtualOpcodes.get(i.opcode);
    const pc = i.pc,
      next = pc + 1;
    let dest = [next];
    if (kind === "capture" || kind === "closure") {
      const count = kind === "capture" ? c : 0;
      requireFormat(
        f.children[b] && Number.isInteger(count) && count >= 0 && count <= 255,
        "bad closure",
      );
      const cells = [];
      for (let k = 0; k < count; k++) {
        const d = records[pc + k];
        requireFormat(
          d &&
            [20, 56, 57].includes(d.opcode) &&
            !d.constantMask &&
            d.operands[1] >= 0 &&
            d.operands[1] <= 65536,
          "invalid capture descriptor",
        );
        d.descriptor = true;
        cells.push({
          kind: d.opcode === 57 ? "register" : "upvalue",
          index: d.operands[1],
          pc: d.pc,
        });
      }
      captures.set(pc, cells);
      dest = [next + count];
    } else if (kind === "jump") dest = [b + 1];
    else if (kind === "test" || kind === "test_copy" || text === "iterator")
      dest = [pc + 2, b + 1];
    else if (kind === "loop") dest = [next, b + 1];
    else if (kind === "return" || text.startsWith("return_")) dest = [];
    if (dest.length !== 1 || kind === "jump") {
      if (next <= records.length) leaders.add(next);
      for (const target of dest) leaders.add(target);
    }
    edges.set(pc, dest);
  }
  for (const dest of edges.values())
    for (const target of dest)
      requireFormat(edges.has(target), "invalid branch or fallthrough");
  const reached = new Set(),
    work = [1];
  while (work.length) {
    const pc = work.pop();
    if (reached.has(pc)) continue;
    reached.add(pc);
    work.push(...edges.get(pc));
  }
  const nodes = [],
    blockOf = new Map(),
    lines = [],
    calls = [];
  const known = new Map();

  for (const i of records) {
    const pc = i.pc;
    if (i.descriptor) continue;
    if (leaders.has(pc)) {
      known.clear();
      nodes.push({
        id: pc,
        pc,
        endPc: pc,
        kind: "block",
        reachable: reached.has(pc),
      });
    }
    const block = nodes.at(-1);
    blockOf.set(pc, block.id);
    block.endPc = pc + (captures.get(pc)?.length ?? 0);
    const [a, b, c] = values(i),
      { text, kind } = virtualOpcodes.get(i.opcode);
    const r = (n) => {
      requireFormat(
        Number.isSafeInteger(n) && n >= 0 && n <= 65536,
        "invalid register operand",
      );
      return "r[" + n + "]";
    };
    const label = (n) => "L" + n;
    let statement, binding;
    const operand = { A: a, B: b, C: c };
    const expand = (t) =>
      t.replace(/\b(r?)([ABC])\b/g, (_, prefix, key) =>
        prefix ? r(operand[key]) : literal(operand[key]),
      );
    const field = (key, access) => {
      if (reached.has(pc) && typeof key === "string")
        fieldRefs.push({
          function: f.id,
          pc,
          name: key,
          kind: "field",
          access,
          block: block.id,
        });
    };
    const targets = edges.get(pc);
    if (kind === "capture" || kind === "closure") {
      binding = { target: f.children[b] };
      statement = r(a) + " = closure(" + literal(binding.target) + ")";
      i.captures = captures.get(pc);
      knownClosures.set(
        i,
        new Set(
          i.captures
            .filter(
              (cell) =>
                cell.kind === "register" && known.get(cell.index)?.target,
            )
            .map((cell) => cell.index),
        ),
      );
    } else if (kind === "test")
      statement =
        "if " +
        expand(text) +
        " then goto " +
        label(pc + 2) +
        " else goto " +
        label(b + 1) +
        " end";
    else if (kind === "jump") statement = "goto " + label(b + 1);
    else if (kind === "test_copy")
      statement =
        "if " +
        r(c) +
        " then " +
        r(a) +
        " = " +
        r(c) +
        "; goto " +
        label(b + 1) +
        " else goto " +
        label(pc + 2) +
        " end";
    else if (kind === "loop")
      statement =
        "if " +
        text +
        "(r, " +
        a +
        ", " +
        (c ?? 0) +
        ") then goto " +
        label(targets[1]) +
        " else goto " +
        label(targets[0]) +
        " end";
    else if (kind === "method")
      statement =
        r(a + 1) +
        " = " +
        r(b) +
        "; " +
        r(a) +
        " = " +
        r(a + 1) +
        "[" +
        literal(c) +
        "]";
    else if (kind === "call") {
      const [result, args] = text.split("_");
      const arg =
        args === "zero"
          ? ""
          : args === "one"
            ? (known.get(a + 1)?.alias ?? r(a + 1))
            : "unpack(r, " +
              (a + 1) +
              ", " +
              (args === "top" ? "top" : b) +
              ")";
      let expr = r(a) + "(" + arg + ")";
      const callee = known.get(a),
        event = known.get(a + 1),
        callback = known.get(a + 2);
      if (reached.has(pc) && callee?.upvalue !== undefined)
        pending.push({ from: f.id, pc, slot: callee.upvalue });
      if (reached.has(pc) && callee?.target)
        calls.push({
          from: f.id,
          target: callee.target,
          pc,
          kind: "call",
          name: callee.target,
          confidence: "static closure",
        });
      if (
        reached.has(pc) &&
        callee?.path === "callbacks.add" &&
        event?.path?.startsWith("e_callbacks.") &&
        callback?.target &&
        args === "fixed" &&
        b === a + 2
      ) {
        calls.push({
          from: f.id,
          target: callback.target,
          pc,
          kind: "registration",
          name: event.path,
          confidence: "static registration",
        });
        expr = "callbacks.add(" + event.path + ", " + r(a + 2) + ")";
      }
      const left = known.get(a + 1)?.value,
        key = known.get(a + 2)?.value;
      if (
        xorSlots?.has(callee?.upvalue) &&
        args === "fixed" &&
        b === a + 2 &&
        typeof left === "string" &&
        typeof key === "string" &&
        key.length
      ) {
        const decoded = Array.from(left, (ch, k) =>
          String.fromCharCode(
            ch.charCodeAt(0) ^ key.charCodeAt((k + 1) % key.length),
          ),
        ).join("");
        expr = literal(decoded);
        binding = { value: decoded };
      }
      statement =
        result === "discard"
          ? expr
          : result === "return"
            ? "return " + expr
            : result === "one"
              ? r(a) + " = " + expr
              : result === "multi"
                ? "top = store_all(r, " + a + ", " + expr + ")"
                : "store_range(r, " + a + ", " + c + ", " + expr + ")";
    } else {
      statement = expand(text);
      if (text === "rA = env[B]" && typeof b === "string")
        binding = { path: b };
      if (text === "rA = up[B]") binding = { upvalue: b };
      if (text === "rA = B") binding = { value: b };
      if (text === "rA = rB") binding = known.get(b);
      if (text === "rA = rB[C]") {
        field(c, "read");
        if (known.get(b)?.path && /^[A-Za-z_]\w*$/.test(c)) {
          const path = known.get(b).path + "." + c;
          if (path.length < 160) {
            binding = { path };
            statement = r(a) + " = " + path;
          }
        }
      }
      if (
        text === "rA = rB[C]" &&
        typeof c === "string" &&
        /^m_[a-zA-Z0-9_]{1,60}$/.test(c)
      ) {
        const alias = c + "_pc" + pc;
        binding = { alias };
        statement =
          "local " +
          alias +
          " = " +
          r(b) +
          "[" +
          literal(c) +
          "]; " +
          r(a) +
          " = " +
          alias;
      }
      if (text === "rA[B] = rC") field(b, "write");
    }
    // Forget aliases across opaque effects, multiple writes and result ranges.
    if (
      kind === "call" ||
      kind === "loop" ||
      kind === "method" ||
      kind === "test_copy" ||
      text.startsWith("clear_")
    )
      known.clear();
    else known.delete(a);
    if (binding) known.set(a, binding);
    limits.remaining -= statement.length;
    requireFormat(limits.remaining >= 0, "readable view size limit");
    lines.push({ pc, endPc: block.endPc, block: block.id, text: statement });
  }
  const cfgEdges = [];
  for (const node of nodes) {
    const end = records[node.endPc - 1];
    let pc = end.pc;
    while (records[pc - 1].descriptor) pc--;
    for (const target of new Set(edges.get(pc)))
      cfgEdges.push({
        from: node.id,
        to: blockOf.get(target),
        kind: "control",
      });
  }
  f.cfg = { nodes, edges: cfgEdges };
  f.pseudocode = { lines };
  f.reconstruction = {
    status: "partial",
    model: "register Lua with VM helper intrinsics",
    reason: "Structural lift. Runtime equivalence unverified.",
    lines,
  };

  return calls;
}

export function recoverVirtualLua(lua) {
  const tokens = lua.tokens ?? [],
    payload = tokens.find(
      (t) => t.type === "StringLiteral" && t.raw.startsWith('"LOL!'),
    );
  if (!payload) return;
  const source = lua.originalSource;
  const signature = tokens
    .filter((t) => t.type !== "Comment")
    .map((t) => (t === payload ? "PAYLOAD" : source.slice(t.start, t.end)));
  if (digest(JSON.stringify(signature)) !== wrapperDigest) return;
  try {
    const bytes = unpack(source.slice(payload.start + 5, payload.end - 1));
    const sha256 = digest(bytes),
      resolver = sha256 === resolverDigest;
    const { functions, totalRecords } = decode(bytes, lua.functions.length);
    const limits = { remaining: 2 ** 21 };
    const fieldRefs = [],
      pending = [],
      knownClosures = new Map();
    const xorBindings = identifyXorBindings(functions);
    const calls = functions.flatMap((f) =>
      recover(
        f,
        xorBindings.get(f.id),
        limits,
        fieldRefs,
        pending,
        knownClosures,
      ),
    );
    calls.push(...capturedCalls(functions, pending, knownClosures));
    for (const f of functions) {
      // Parse each lifted prototype independently, retaining its PC labels.
      const groups = new Map(f.cfg.nodes.map((n) => [n.id, []]));
      for (const row of f.reconstruction.lines)
        groups.get(row.block).push(row.text);
      const view = Array.from(
        groups,
        ([id, body]) => "::L" + id + ":: do\n" + body.join("\n") + "\nend",
      ).join("\n");
      luaparse.parse(view, { luaVersion: "LuaJIT" });
    }
    lua.info.virtualRecovery = {
      status: "decoded",
      profile: "LuaObfuscator 0.10.5 / resolver dispatcher",
      sha256,
      bytesConsumed: bytes.length,
      functions: functions.length,
      instructionRecords: totalRecords,
      branchTargetsChecked: true,
      readableViewParsed: true,
      runtimeEquivalence: "unverified",
      sourceLineSensitive: resolver
        ? "Startup guard compares an error location with line 1."
        : "unknown",
    };
    lua.functions.push(...functions);
    lua.callGraph.push(...calls);
    lua.xrefs.push(...fieldRefs);
  } catch (error) {
    lua.info.virtualRecovery = {
      status: "unsupported",
      reason: String(error.message).slice(0, 240),
    };
  }
}
