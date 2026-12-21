import { JVMClassError } from "./reader.mjs";

// Opcodes ordered numerically per the JVM Specification, chapter 6.
const names = `
nop aconst_null iconst_m1 iconst_0 iconst_1 iconst_2 iconst_3 iconst_4 iconst_5 lconst_0 lconst_1 fconst_0 fconst_1 fconst_2 dconst_0 dconst_1
bipush sipush ldc ldc_w ldc2_w iload lload fload dload aload iload_0 iload_1 iload_2 iload_3 lload_0 lload_1
lload_2 lload_3 fload_0 fload_1 fload_2 fload_3 dload_0 dload_1 dload_2 dload_3 aload_0 aload_1 aload_2 aload_3 iaload laload
faload daload aaload baload caload saload istore lstore fstore dstore astore istore_0 istore_1 istore_2 istore_3 lstore_0
lstore_1 lstore_2 lstore_3 fstore_0 fstore_1 fstore_2 fstore_3 dstore_0 dstore_1 dstore_2 dstore_3 astore_0 astore_1 astore_2 astore_3 iastore
lastore fastore dastore aastore bastore castore sastore pop pop2 dup dup_x1 dup_x2 dup2 dup2_x1 dup2_x2 swap
iadd ladd fadd dadd isub lsub fsub dsub imul lmul fmul dmul idiv ldiv fdiv ddiv
irem lrem frem drem ineg lneg fneg dneg ishl lshl ishr lshr iushr lushr iand land
ior lor ixor lxor iinc i2l i2f i2d l2i l2f l2d f2i f2l f2d d2i d2l
d2f i2b i2c i2s lcmp fcmpl fcmpg dcmpl dcmpg ifeq ifne iflt ifge ifgt ifle if_icmpeq
if_icmpne if_icmplt if_icmpge if_icmpgt if_icmple if_acmpeq if_acmpne goto jsr ret tableswitch lookupswitch ireturn lreturn freturn dreturn
areturn return getstatic putstatic getfield putfield invokevirtual invokespecial invokestatic invokeinterface invokedynamic new newarray anewarray arraylength athrow
checkcast instanceof monitorenter monitorexit wide multianewarray ifnull ifnonnull goto_w jsr_w
`.trim().split(/\s+/);

const hex = (value) => "0x" + value.toString(16);
const operandTags = new Map([
  ["ldc", [3, 4, 7, 8, 15, 16, 17]], ["ldc_w", [3, 4, 7, 8, 15, 16, 17]], ["ldc2_w", [5, 6, 17]],
  ...["getstatic", "putstatic", "getfield", "putfield"].map((name) => [name, [9]]),
  ["invokevirtual", [10]], ["invokespecial", [10, 11]], ["invokestatic", [10, 11]],
  ["invokeinterface", [11]], ["invokedynamic", [18]],
  ...["new", "anewarray", "checkcast", "instanceof", "multianewarray"].map((name) => [name, [7]]),
]);
const noFallthrough = new Set([
  "return", "ireturn", "lreturn", "freturn", "dreturn", "areturn", "athrow",
  "goto", "goto_w", "lookupswitch", "tableswitch", "ret", "ret_w",
]);

function localSlots(reader, index, opcode, maximum, row) {
  const width = ["l", "d"].includes(opcode[0]) ? 2 : 1;
  if (index + width > maximum) reader.fail("contains an out-of-range local index");
  row.operands.push(index);
}

function switchTargets(reader, row, state) {
  const pc = row.offset;
  while (reader.offset % 4 !== 0)
    if (reader.u8() !== 0) reader.fail("contains invalid switch padding");
  const targets = [{ target: pc + reader.i32(), match: null }];
  if (row.mnemonic === "tableswitch") {
    const low = reader.i32(), high = reader.i32();
    const length = high - low + 1;
    if (length < 1 || length > 4096) reader.fail("exceeds the tableswitch target budget");
    for (let n = 0; n < length; n++) targets.push({ target: pc + reader.i32(), match: low + n });
  } else {
    const length = reader.i32();
    if (length < 0 || length > 4096) reader.fail("exceeds the lookupswitch pair budget");
    for (let n = 0, last = -Infinity; n < length; n++) {
      const match = reader.i32();
      if (match <= last) reader.fail("contains unsorted lookupswitch matches");
      targets.push({ target: pc + reader.i32(), match });
      last = match;
    }
  }
  state.targets += targets.length;
  if (state.targets > 16000) reader.fail("exceeds the branch target budget");
  row.targets = targets;
}

function readOne(reader, pool, localCount, budget, rows) {
  const offset = reader.offset;
  const fileOffset = reader.position;
  const opcode = reader.u8();
  const mnemonic = names[opcode];
  if (!mnemonic) reader.fail("contains an undefined or reserved opcode");
  const row = { index: rows.length, offset, fileOffset, address: hex(offset), opcode, mnemonic, operands: [] };
  function constant(index) {
    const value = pool[index];
    if (!value || !operandTags.get(mnemonic).includes(value.tag))
      reader.fail("contains an invalid constant-pool operand");
    row.operands.push(index);
    row.constantIndex = index;
    return value;
  }
  if (mnemonic === "bipush") row.operands.push(reader.i8());
  else if (mnemonic === "sipush") row.operands.push(reader.i16());
  else if (mnemonic === "ldc") constant(reader.u8());
  else if (operandTags.has(mnemonic) && !["invokeinterface", "invokedynamic", "multianewarray"].includes(mnemonic))
    constant(reader.u16());
  else if (/^[ilfda](?:load|store)$/.test(mnemonic) || mnemonic === "ret")
    localSlots(reader, reader.u8(), mnemonic, localCount, row);
  else if (/^[ilfda](?:load|store)_[0-3]$/.test(mnemonic)) {
    const index = Number(mnemonic.at(-1));
    localSlots(reader, index, mnemonic, localCount, row);
  } else if (mnemonic === "iinc") {
    localSlots(reader, reader.u8(), mnemonic, localCount, row);
    row.operands.push(reader.i8());
  } else if ((opcode >= 0x99 && opcode <= 0xa8) || (opcode >= 0xc6 && opcode <= 0xc9)) {
    const displacement = opcode >= 0xc8 ? reader.i32() : reader.i16();
    row.targets = [{ target: offset + displacement, match: null }];
    if (++budget.targets > 16000) reader.fail("exceeds the branch target budget");
  } else if (mnemonic === "lookupswitch" || mnemonic === "tableswitch") {
    switchTargets(reader, row, budget);
  } else if (mnemonic === "invokeinterface" || mnemonic === "invokedynamic") {
    constant(reader.u16());
    const count = reader.u8(), reserved = reader.u8();
    if (reserved !== 0 || (mnemonic === "invokeinterface" ? count === 0 : count !== 0))
      reader.fail("contains invalid invoke count or reserved operand");
    if (mnemonic === "invokeinterface") row.operands.push(count);
  } else if (mnemonic === "newarray") {
    const tag = reader.u8();
    if (tag < 4 || tag > 11) reader.fail("contains an invalid array element tag");
    row.operands.push(tag);
  } else if (mnemonic === "multianewarray") {
    const array = constant(reader.u16());
    const shape = pool[array.references[0]].value;
    const dimensions = reader.u8();
    if (!dimensions || !shape.startsWith("[".repeat(dimensions)))
      reader.fail("contains an invalid array dimension count");
    row.operands.push(dimensions);
  } else if (mnemonic === "wide") {
    const underlying = names[reader.u8()];
    if (!underlying || !/^(?:[ilfda](?:load|store)|ret|iinc)$/.test(underlying))
      reader.fail("contains an invalid wide opcode operand");
    row.mnemonic = underlying + "_w";
    localSlots(reader, reader.u16(), underlying, localCount, row);
    if (underlying === "iinc") row.operands.push(reader.i16());
  }
  if (budget.major > 50 && ["jsr", "jsr_w", "ret", "ret_w"].includes(row.mnemonic))
    reader.fail("contains obsolete subroutine instructions outside the supported versions");
  if (row.targets) {
    const isSwitch = mnemonic === "lookupswitch" || mnemonic === "tableswitch";
    row.operandText = row.targets.map(({ match, target }) =>
      isSwitch ? (match ?? "default") + " → " + target : String(target)).join(", ");
  } else if (row.operands.length) {
    row.operandText = row.operands.join(", ");
  }
  row.size = reader.offset - offset;
  return row;
}

export function disassemble(reader, pool, localCount, budget) {
  const rows = [];
  while (!reader.done) {
    if (++budget.instructions > 24000) reader.fail("exceeds the instruction budget");
    rows.push(readOne(reader, pool, localCount, budget, rows));
  }
  if (!noFallthrough.has(rows.at(-1)?.mnemonic))
    reader.fail("has a fall-through path past the end of a method");
  const byOffset = new Map(rows.map((row) => [row.offset, row.index]));
  for (const row of rows) {
    for (const target of row.targets ?? []) {
      if (!byOffset.has(target.target))
        throw new JVMClassError("contains a branch outside instruction boundaries", row.fileOffset);
    }
  }
  return { rows, byOffset };
}

export function controlFlow(rows, handlers, budget) {
  const start = new Map(rows.map((row) => [row.offset, row.index]));
  const nodes = rows.map((row) => ({ id: "b" + row.index, address: row.address, offset: row.offset, reachable: false }));
  const edges = [];
  const outgoing = new Map();
  let capped = false;
  function add(from, to, kind, match = null) {
    if (edges.length >= 32000 || budget.edges >= 48000) {
      capped = true;
      return;
    }
    budget.edges++;
    const source = nodes[from].id, target = nodes[to].id;
    edges.push({ from: source, to: target, kind, ...(match === null ? {} : { match }),
      confidence: kind === "exception" || kind === "subroutine-return" ? "possible" : "decoded" });
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from).push(to);
  }
  for (const row of rows) {
    const { mnemonic, index } = row;
    for (const path of row.targets ?? []) add(index, start.get(path.target), "branch", path.match);
    // A subroutine normally returns to the instruction after jsr, but only the
    // return address in ret's local decides that.
    if (mnemonic === "jsr" || mnemonic === "jsr_w") add(index, index + 1, "subroutine-return");
    else if (!noFallthrough.has(mnemonic)) add(index, index + 1, "fall-through");
    for (const handler of handlers)
      if (handler.start <= row.offset && row.offset < handler.end)
        add(index, start.get(handler.handler), "exception");
  }
  const pending = nodes.length ? [0] : [];
  while (pending.length) {
    const node = pending.pop();
    if (nodes[node].reachable) continue;
    nodes[node].reachable = true;
    for (const next of outgoing.get(node) ?? []) pending.push(next);
  }
  return { status: capped ? "partial" : "decoded", entry: nodes[0]?.id ?? null, nodes, edges };
}
