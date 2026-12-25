import { compareExpressions } from "./proof.mjs";

const ops = new Set(["add", "sub", "mul", "and", "or", "xor"]);
const stackOps = new Set([
  "load32", "load64", "store32", "store64", "frame.add32",
  "frame.save", "frame.establish", "frame.restore", "stack.adjust",
]);
const identityOps = new Set(["copy", "load32", "load64", "store32", "store64"]);
const accepted = new Set([...ops, ...stackOps, "copy", "return", "nop",
  "store.bytes", "assemble.bytes"]);

function stackBytes(row, access) {
  const memory = row.memoryAccess;
  const size = row.valueBits / 8;
  const offset = memory?.entryRelativeOffset;
  if (memory?.object !== "local-stack" || memory.representation !== "byte-ssa" ||
      memory.access !== access || memory.bytes !== size || !["big", "little"].includes(memory.endian) ||
      !Number.isInteger(offset) || offset >= 0 || offset < -65536 ||
      offset + size > 0 || offset % size !== 0)
    throw Error("Unverified local byte access");
  return Array.from({ length: size }, (_, i) =>
    "stack_byte_" + (-offset - (memory.endian === "big" ? size - 1 - i : i)));
}

function sameValues(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// Cached SSA is evidence for a proof. Verify its producer's instruction
// widths, uses and return link before translating it into mathematical terms.
function validateStraightLineSSA(semantic, instructions, width) {
  const fail = () => {
    throw Error("Saved SSA disagrees with the native instruction IR. Reanalyze the input.");
  };
  const reaching = new Map();
  const definitions = new Map();
  const ids = new Set();
  for (const def of semantic.ssa) {
    if (typeof def.id !== "string" || def.id.startsWith("#") || ids.has(def.id)) fail();
    ids.add(def.id);
    if (def.op === "input") {
      if (!semantic.inputs.includes(def.register) || reaching.has(def.register) ||
          def.operands.length !== 0 || def.width !== width || def.operationBits !== width) fail();
      reaching.set(def.register, def.id);
    } else {
      const key = def.address + ":" + def.register;
      if (definitions.has(key)) fail();
      definitions.set(key, def);
    }
  }
  if (reaching.size !== semantic.inputs.length) fail();
  let previous = -1n;
  const returns = semantic.references.filter((link) => link.user === "return");
  for (const row of instructions) {
    if (!/^0x[0-9a-f]{1,16}$/.test(row.address) ||
        BigInt(row.address) <= previous || ![32, 64].includes(row.valueBits) ||
        row.valueBits > width) fail();
    previous = BigInt(row.address);
    const storeBytes = row.op === "store.bytes";
    const loadBytes = row.op === "assemble.bytes";
    const assigns = identityOps.has(row.op) || ops.has(row.op) ||
      row.op === "frame.add32" || loadBytes;
    const count = ops.has(row.op) || row.op === "frame.add32" ? 2
      : identityOps.has(row.op) || row.op === "return" || storeBytes ? 1
      : loadBytes ? row.valueBits / 8 : 0;
    if (row.operands.length !== count) fail();
    if (loadBytes && !sameValues(row.operands, stackBytes(row, "read"))) fail();
    if (storeBytes ? !sameValues(row.writes, stackBytes(row, "write"))
                   : row.writes.length !== Number(assigns)) fail();
    const args = row.operands.map((operand) =>
      /^#\d+$/.test(operand) ? operand : reaching.get(operand));
    if (args.includes(undefined)) fail();
    if (row.op === "return") {
      if (row !== instructions.at(-1) || args.length !== 1 || returns.length !== 1 ||
          returns[0].address !== row.address || returns[0].definition !== args[0]) fail();
    }
    for (const [index, dest] of row.writes.entries()) {
      const key = row.address + ":" + dest;
      const def = definitions.get(key);
      const operation = storeBytes ? "extract.byte" : row.op;
      const operands = storeBytes ? [args[0], "#" + index * 8] : args;
      if (!def || def.op !== operation || def.operationBits !== row.valueBits ||
          !sameValues(def.operands, operands) || (storeBytes && def.width !== 8)) fail();
      reaching.set(dest, def.id);
      definitions.delete(key);
    }
  }
  if (definitions.size) fail();
  return returns[0];
}

// Width of the architectural integer return register. A low 32-bit
// projection on a 64-bit ISA describes only half of it. Unknown inputs are
// treated as 64-bit unless the registers can only belong to IA-32.
function returnRegisterBits(fn) {
  const arch = fn.architecture;
  if (arch === "arm64" || arch === "x86_64") return 64;
  if (arch === "x86") return 32;
  if (arch !== undefined) throw Error("Native proof supports ARM64, x86-64 and IA-32 scalar projections");
  return 64;
}

export function scalarExpression(fn, carriers) {
  const semantic = fn.semantic;
  const instructions = semantic?.status === "modeled" ? semantic.ir?.filter((row) => row.reachable) : null;
  if (
    !instructions?.length ||
    instructions.some((row) => !accepted.has(row.op))
  )
    throw Error(
      "Expected a fully modeled straight-line function with bounded stack effects",
    );
  const returns = instructions.filter((row) => row.op === "return");
  const inputs = new Set(semantic.inputs);
  if (
    returns.length !== 1 ||
    carriers.length !== inputs.size ||
    new Set(carriers).size !== inputs.size ||
    carriers.some((name) => !inputs.has(name))
  )
    throw Error("Provide each observed entry carrier in positional order");
  const projected = semantic.valueBits;
  if (![32, 64].includes(projected)) throw Error("Unsupported scalar width");
  const root = validateStraightLineSSA(semantic, instructions, projected);
  // Compare the whole architectural return register (9.1 audit CA-01). In a
  // low-word projection every accepted register write is a 32-bit write,
  // which zero-extends on ARM64 and x86-64. An entry carrier that reaches
  // the return unchanged keeps all of its 64 bits.
  const width = Math.max(projected, returnRegisterBits(fn));
  const widened = width !== projected;
  const positional = carriers.map((_, index) => "arg" + index);
  const values = new Map(semantic.ssa.map((row) => [row.id, row]));
  const trace = new Set([returns[0].address]);
  const stackAccesses = instructions.flatMap((row) => {
    return [...new Set([...row.operands, ...row.writes])]
      .filter((name) => name.startsWith("stack_"))
      .map((slot) => ({ address: row.address, operation: row.op, slot,
        valueBits: slot.startsWith("stack_byte_") ? 8 : row.valueBits }));
  });
  let nodes = 0;

  function expression(id, depth) {
    if (++nodes > 100 || depth > 16)
      throw Error("Native expression exceeds the proof translation budget");
    if (id[0] === "#") {
      const mask = (1n << BigInt(width)) - 1n;
      return "0x" + (BigInt(id.slice(1)) & mask).toString(16);
    }
    const d = values.get(id);
    if (!d) throw Error("SSA operand is unresolved");
    trace.add(d.address);
    if (d.op === "input") {
      const index = carriers.indexOf(d.register);
      if (index < 0) throw Error("SSA input carrier is unresolved");
      if (widened && depth > 0) return ["and", positional[index], "0xffffffff"];
      return positional[index];
    }
    const args = d.operands.map((operand) => expression(operand, depth + 1));
    let term;
    if (identityOps.has(d.op) && args.length === 1) term = args[0];
    else if (d.op === "extract.byte" && args.length === 2)
      term = ["and", ["lshr", args[0], args[1]], "0xff"];
    else if (d.op === "assemble.bytes" && args.length === d.operationBits / 8)
      term = args.reduce((terms, value, i) => i === 0 ? value :
        ["or", terms, ["shl", value, "0x" + (8 * i).toString(16)]], null);
    else if (d.op === "frame.add32" && args.length === 2)
      term = ["add", ...args];
    else if (ops.has(d.op) && args.length === 2) term = [d.op, ...args];
    else throw Error("SSA operation is outside the proof translation subset");
    if (width === 64 && d.operationBits === 32)
      return ["and", term, "0xffffffff"];
    return term;
  }

  return {
    address: fn.address,
    carriers: [...carriers],
    width,
    projectedBits: projected,
    inputs: positional,
    term: expression(root.definition, 0),
    addresses: [...trace],
    stackAccesses,
    byteStack: semantic.memoryModel === "local-byte-ssa",
  };
}

export async function compareNativeProjections(
  left,
  right,
  leftCarriers,
  rightCarriers,
  assume = [],
) {
  const scope =
    "Straight-line scalar return-value projection under the supplied positional carrier correspondence";
  let a, b;
  try {
    a = scalarExpression(left, leftCarriers);
    b = scalarExpression(right, rightCarriers);
    if (a.width !== b.width || a.inputs.length !== b.inputs.length)
      throw Error("The projections need matching widths and input counts");
  } catch (error) {
    return {
      status: "unsupported",
      scope,
      diagnostics: [error.message],
      counterexample: null,
    };
  }
  let result;
  try {
    result = await compareExpressions({
      width: a.width, inputs: a.inputs, left: a.term, right: b.term, assume,
    });
  } catch (error) {
    return { status: "unsupported", scope, diagnostics: [error.message], counterexample: null };
  }
  return {
    ...result,
    scope: scope + " over the full " + a.width + "-bit return register",
    analysisProjectionBits: { left: a.projectedBits, right: b.projectedBits },
    memoryAssumptions: a.stackAccesses.length || b.stackAccesses.length
      ? [
          "All accessed frame bytes are initialized before each read.",
          a.byteStack || b.byteStack
            ? "Overlaps are evaluated by byte position within a confined local leaf frame using the image's data endianness."
            : "Promoted slots are disjoint and confined to the current leaf frame.",
          "The proof compares only returned values. Frame bytes are not externally observed.",
        ]
      : [],
    left: {
      address: a.address,
      evidence: a.addresses,
      stackAccesses: a.stackAccesses,
      carriers: a.carriers,
    },
    right: {
      address: b.address,
      evidence: b.addresses,
      stackAccesses: b.stackAccesses,
      carriers: b.carriers,
    },
  };
}
