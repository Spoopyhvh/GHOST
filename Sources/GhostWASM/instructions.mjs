import { readBlockType, readValueType } from "./reader.mjs";

const noImmediate = new Map([
  [0x00, "unreachable"],
  [0x01, "nop"],
  [0x05, "else"],
  [0x0b, "end"],
  [0x0f, "return"],
  [0x1a, "drop"],
  [0x1b, "select"],
  [0xd1, "ref.is_null"],
]);
const indirect = new Map([[0x11, "call_indirect"]]);
const indexed = new Map([
  [0x0c, "br"],
  [0x0d, "br_if"],
  [0x10, "call"],
  [0x20, "local.get"],
  [0x21, "local.set"],
  [0x22, "local.tee"],
  [0x23, "global.get"],
  [0x24, "global.set"],
  [0x25, "table.get"],
  [0x26, "table.set"],
  [0x3f, "memory.size"],
  [0x40, "memory.grow"],
  [0xd2, "ref.func"],
]);
const structured = new Map([
  [0x02, "block"],
  [0x03, "loop"],
  [0x04, "if"],
]);
const mem = [
  "i32.load",
  "i64.load",
  "f32.load",
  "f64.load",
  "i32.load8_s",
  "i32.load8_u",
  "i32.load16_s",
  "i32.load16_u",
  "i64.load8_s",
  "i64.load8_u",
  "i64.load16_s",
  "i64.load16_u",
  "i64.load32_s",
  "i64.load32_u",
  "i32.store",
  "i64.store",
  "f32.store",
  "f64.store",
  "i32.store8",
  "i32.store16",
  "i64.store8",
  "i64.store16",
  "i64.store32",
];
const numeric = new Map();
function addOps(start, type, names, pops, resultType = type) {
  names.split(" ").forEach((name, index) =>
    numeric.set(start + index, {
      mnemonic: type + "." + name,
      inputs: Array(pops).fill(type),
      outputs: [resultType],
    }),
  );
}
for (const [type, startTest, startCompare, startUnary] of [
  ["i32", 0x45, 0x46, 0x67],
  ["i64", 0x50, 0x51, 0x79],
]) {
  addOps(startTest, type, "eqz", 1, "i32");
  addOps(
    startCompare,
    type,
    "eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u",
    2,
    "i32",
  );
  addOps(startUnary, type, "clz ctz popcnt", 1);
  addOps(
    startUnary + 3,
    type,
    "add sub mul div_s div_u rem_s rem_u and or xor shl shr_s shr_u rotl rotr",
    2,
  );
}
for (const [type, startCompare, startUnary] of [
  ["f32", 0x5b, 0x8b],
  ["f64", 0x61, 0x99],
]) {
  addOps(startCompare, type, "eq ne lt gt le ge", 2, "i32");
  addOps(startUnary, type, "abs neg ceil floor trunc nearest sqrt", 1);
  addOps(startUnary + 7, type, "add sub mul div min max copysign", 2);
}
const conversions = [
  ["i32.wrap_i64", "i64"],
  ["i32.trunc_f32_s", "f32"],
  ["i32.trunc_f32_u", "f32"],
  ["i32.trunc_f64_s", "f64"],
  ["i32.trunc_f64_u", "f64"],
  ["i64.extend_i32_s", "i32"],
  ["i64.extend_i32_u", "i32"],
  ["i64.trunc_f32_s", "f32"],
  ["i64.trunc_f32_u", "f32"],
  ["i64.trunc_f64_s", "f64"],
  ["i64.trunc_f64_u", "f64"],
  ["f32.convert_i32_s", "i32"],
  ["f32.convert_i32_u", "i32"],
  ["f32.convert_i64_s", "i64"],
  ["f32.convert_i64_u", "i64"],
  ["f32.demote_f64", "f64"],
  ["f64.convert_i32_s", "i32"],
  ["f64.convert_i32_u", "i32"],
  ["f64.convert_i64_s", "i64"],
  ["f64.convert_i64_u", "i64"],
  ["f64.promote_f32", "f32"],
  ["i32.reinterpret_f32", "f32"],
  ["i64.reinterpret_f64", "f64"],
  ["f32.reinterpret_i32", "i32"],
  ["f64.reinterpret_i64", "i64"],
  ["i32.extend8_s", "i32"],
  ["i32.extend16_s", "i32"],
  ["i64.extend8_s", "i64"],
  ["i64.extend16_s", "i64"],
  ["i64.extend32_s", "i64"],
];
conversions.forEach(([mnemonic, input], index) =>
  numeric.set(0xa7 + index, {
    mnemonic,
    inputs: [input],
    outputs: [mnemonic.slice(0, 3)],
  }),
);

function rawFloat(reader, size) {
  const bytes = reader.sub(size);
  return (
    "0x" +
    Buffer.from(bytes.bytes.subarray(bytes.pos, bytes.end))
      .reverse()
      .toString("hex")
  );
}

export function readInstruction(reader, index) {
  const offset = reader.pos;
  const opcode = reader.byte();
  let mnemonic,
    operands = [],
    stack = null;
  if (noImmediate.has(opcode)) mnemonic = noImmediate.get(opcode);
  else if (indexed.has(opcode)) {
    mnemonic = indexed.get(opcode);
    operands = [reader.u32()];
  } else if (indirect.has(opcode)) {
    mnemonic = indirect.get(opcode);
    operands = [reader.u32(), reader.u32()];
  } else if (structured.has(opcode)) {
    mnemonic = structured.get(opcode);
    operands = [readBlockType(reader)];
  } else if (opcode === 0x0e) {
    mnemonic = "br_table";
    operands = [reader.vec(256, (r) => r.u32()), reader.u32()];
  } else if (opcode === 0x1c) {
    mnemonic = "select_typed";
    operands = [reader.vec(16, readValueType)];
  } else if (opcode >= 0x28 && opcode <= 0x3e) {
    mnemonic = mem[opcode - 0x28];
    const alignment = reader.u32();
    if (alignment > 4) reader.unsupported("non-MVP memory immediate", offset);
    operands = [{ alignment, offset: reader.u32(), memory: 0 }];
    const value = mnemonic.slice(0, 3);
    stack =
      opcode <= 0x35
        ? { inputs: ["i32"], outputs: [value] }
        : { inputs: ["i32", value], outputs: [] };
  } else if (opcode >= 0x41 && opcode <= 0x44) {
    const type = ["i32", "i64", "f32", "f64"][opcode - 0x41];
    mnemonic = type + ".const";
    const value =
      opcode === 0x41
        ? Number(reader.leb(32, true))
        : opcode === 0x42
          ? reader.leb(64, true).toString(10)
          : rawFloat(reader, opcode === 0x43 ? 4 : 8);
    operands = [value];
    stack = { inputs: [], outputs: [type] };
  } else if (numeric.has(opcode)) {
    const operation = numeric.get(opcode);
    mnemonic = operation.mnemonic;
    stack = { inputs: operation.inputs, outputs: operation.outputs };
  } else if (opcode === 0xd0) {
    mnemonic = "ref.null";
    operands = [Number(reader.leb(33, true))];
  } else
    reader.unsupported("unsupported opcode 0x" + opcode.toString(16), offset);
  return {
    index,
    offset,
    address: "0x" + offset.toString(16),
    endOffset: reader.pos,
    opcode,
    mnemonic,
    operands,
    stack,
  };
}

const isStructured = (name) =>
  name === "block" || name === "loop" || name === "if";

export function readBody(reader, instructions, budget) {
  const root = { kind: "function", start: -1, elseIndex: null };
  const frames = [root];
  const transfers = new Map();
  while (frames.length) {
    if (++budget.instructions > 8192)
      reader.unsupported("module instruction budget exceeded");
    const row = readInstruction(reader, instructions.length);
    instructions.push(row);
    if (isStructured(row.mnemonic)) {
      if (frames.length >= 128)
        reader.unsupported("structured nesting exceeds analysis budget");
      const frame = { kind: row.mnemonic, start: row.index, elseIndex: null };
      frames.push(frame);
      transfers.set(row.index, { frame });
    } else if (row.mnemonic === "else") {
      const frame = frames.at(-1);
      if (frame.kind !== "if" || frame.elseIndex !== null)
        reader.fail("unexpected else", row.offset);
      frame.elseIndex = row.index;
      transfers.set(row.index, { frame });
    } else if (row.mnemonic === "end") {
      const frame = frames.pop();
      frame.end = row.index;
    } else if (["br", "br_if", "br_table"].includes(row.mnemonic)) {
      const depths =
        row.mnemonic === "br_table"
          ? [...row.operands[0], row.operands[1]]
          : row.operands;
      budget.labels += depths.length;
      if (budget.labels > 16384)
        reader.unsupported("module branch target budget exceeded");
      const targets = depths.map((depth) => {
        const target = frames.at(-1 - depth);
        if (!target)
          reader.fail("branch depth exceeds enclosing blocks", row.offset);
        return target;
      });
      transfers.set(row.index, { targets });
    }
  }
  reader.done();
  return edgesFor(instructions, transfers, root);
}

function edgesFor(instructions, transfers, root) {
  const edges = [];
  function add(index, target, kind, arm) {
    const to = instructions[target]?.address ?? "exit";
    edges.push({
      from: instructions[index].address,
      to,
      kind,
      ...(arm === undefined ? {} : { arm }),
    });
  }
  const destination = (frame) =>
    frame.kind === "loop" ? frame.start + 1 : frame.end + 1;
  for (const row of instructions) {
    const { index, mnemonic } = row;
    const transfer = transfers.get(index);
    if (mnemonic === "if") {
      add(index, index + 1, "if-true");
      const { frame } = transfer;
      add(index, (frame.elseIndex ?? frame.end) + 1, "if-false");
    } else if (mnemonic === "else")
      add(index, transfer.frame.end + 1, "if-merge");
    else if (mnemonic === "br" || mnemonic === "br_if") {
      add(index, destination(transfer.targets[0]), "branch");
      if (mnemonic === "br_if") add(index, index + 1, "fallthrough");
    } else if (mnemonic === "br_table") {
      transfer.targets.forEach((frame, arm) =>
        add(
          index,
          destination(frame),
          "branch-table",
          arm === transfer.targets.length - 1 ? "default" : arm,
        ),
      );
    } else if (mnemonic === "return" || index === root.end)
      add(index, instructions.length, "return");
    else if (mnemonic === "unreachable")
      add(index, instructions.length, "trap");
    else add(index, index + 1, "next");
  }
  return edges;
}
