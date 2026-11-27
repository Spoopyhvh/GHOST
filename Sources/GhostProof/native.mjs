import { compareExpressions } from "./proof.mjs";

const ops = new Set(["add", "sub", "mul", "and", "or", "xor"]);
const stackOps = new Set([
  "load32", "load64", "store32", "store64", "frame.add32",
  "frame.save", "frame.establish", "frame.restore", "stack.adjust",
]);
const identityOps = new Set(["copy", "load32", "load64", "store32", "store64"]);
const accepted = new Set([...ops, ...stackOps, "copy", "return", "nop"]);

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
      if (definitions.has(def.address)) fail();
      definitions.set(def.address, def);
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
    const assigns = identityOps.has(row.op) || ops.has(row.op) || row.op === "frame.add32";
    const count = ops.has(row.op) || row.op === "frame.add32" ? 2
      : identityOps.has(row.op) || row.op === "return" ? 1 : 0;
    if (row.writes.length !== Number(assigns) || row.operands.length !== count) fail();
    const args = row.operands.map((operand) =>
      /^#\d+$/.test(operand) ? operand : reaching.get(operand));
    if (args.includes(undefined)) fail();
    if (row.op === "return") {
      if (row !== instructions.at(-1) || args.length !== 1 || returns.length !== 1 ||
          returns[0].address !== row.address || returns[0].definition !== args[0]) fail();
    }
    const def = definitions.get(row.address);
    if (!row.writes.length) {
      if (def) fail();
      continue;
    }
    if (row.writes.length !== 1 || !def || def.op !== row.op ||
        def.operationBits !== row.valueBits || def.register !== row.writes[0] ||
        def.operands.length !== args.length || args.some((arg, i) => def.operands[i] !== arg)) fail();
    reaching.set(def.register, def.id);
    definitions.delete(row.address);
  }
  if (definitions.size) fail();
  return returns[0];
}

export function scalarExpression(fn, carriers) {
  const semantic = fn.semantic;
  const instructions = semantic?.ir?.filter((row) => row.reachable);
  if (
    semantic?.status !== "modeled" ||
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
  const width = semantic.valueBits;
  if (![32, 64].includes(width)) throw Error("Unsupported scalar width");
  const root = validateStraightLineSSA(semantic, instructions, width);
  const positional = carriers.map((_, index) => "arg" + index);
  const values = new Map(semantic.ssa.map((row) => [row.id, row]));
  const trace = new Set([returns[0].address]);
  const stackAccesses = instructions.flatMap((row) => {
    const slot = [...row.operands, ...row.writes].find((name) => name.startsWith("stack_"));
    if (!slot) return [];
    return [{ address: row.address, operation: row.op, slot, valueBits: row.valueBits }];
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
      return positional[index];
    }
    const args = d.operands.map((operand) => expression(operand, depth + 1));
    let term;
    if (identityOps.has(d.op) && args.length === 1) term = args[0];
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
    inputs: positional,
    term: expression(root.definition, 0),
    addresses: [...trace],
    stackAccesses,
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
  const result = await compareExpressions({
    width: a.width,
    inputs: a.inputs,
    left: a.term,
    right: b.term,
    assume,
  });
  return {
    ...result,
    scope: scope + " at " + a.width + " bits",
    memoryAssumptions: a.stackAccesses.length || b.stackAccesses.length
      ? [
          "Aligned frame slots are initialized before each read.",
          "Promoted slots are disjoint and confined to the current leaf frame.",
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
