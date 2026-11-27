import { compareExpressions } from "./proof.mjs";

const ops = new Set(["add", "sub", "mul", "and", "or", "xor"]);
const accepted = new Set([...ops, "copy", "return", "nop"]);

export function scalarExpression(fn, carriers) {
  const semantic = fn.semantic;
  const instructions = semantic?.ir?.filter((row) => row.reachable);
  if (
    semantic?.status !== "modeled" ||
    !instructions?.length ||
    instructions.some((row) => !accepted.has(row.op))
  )
    throw Error(
      "Expected a fully modeled straight-line register-only function",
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
  const width = semantic.valueBits ?? 32;
  if (![32, 64].includes(width)) throw Error("Unsupported scalar width");
  const positional = carriers.map((_, index) => "arg" + index);
  const values = new Map(semantic.ssa.map((row) => [row.id, row]));
  const root = semantic.references.find(
    (row) => row.user === "return" && row.address === returns[0].address,
  );
  if (!root) throw Error("Missing scalar return definition");
  const trace = new Set();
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
    if (d.op === "copy" && args.length === 1) term = args[0];
    else if (ops.has(d.op) && args.length === 2) term = [d.op, ...args];
    else throw Error("SSA operation is outside the proof translation subset");
    if (width === 64 && d.operationBits === 32)
      return ["and", term, "0xffffffff"];
    return term;
  }

  return {
    width,
    inputs: positional,
    term: expression(root.definition, 0),
    addresses: [...trace],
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
    scope,
    left: {
      address: left.address,
      evidence: a.addresses,
      carriers: leftCarriers,
    },
    right: {
      address: right.address,
      evidence: b.addresses,
      carriers: rightCarriers,
    },
  };
}
