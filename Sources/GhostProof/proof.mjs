import { withProofContext } from "./runtime.mjs";

const hex = (value) => "0x" + value.toString(16);
const binaryOps = {
  add: "add",
  sub: "sub",
  mul: "mul",
  and: "and",
  or: "or",
  xor: "xor",
  shl: "shl",
  lshr: "lshr",
  ashr: "shr",
};
const comparisons = {
  eq: "eq",
  ne: "neq",
  ult: "ult",
  ule: "ule",
  slt: "slt",
  sle: "sle",
};
const limits = {
  inputCount: 8,
  nodes: 256,
  depth: 20,
  queries: 64,
  queryTimeoutMs: 150,
};

function domain(z3, specification, operationFields) {
  const allowed = ["width", "inputs", "assume", ...operationFields];
  if (!specification || typeof specification !== "object" || Array.isArray(specification) ||
      Object.keys(specification).some((field) => !allowed.includes(field))) {
    throw Error("Scalar specification contains an unsupported field or is not an object");
  }
  const { width, inputs, assume = [] } = specification;
  if (
    ![8, 16, 32, 64].includes(width) ||
    !Array.isArray(inputs) ||
    inputs.length > limits.inputCount ||
    new Set(inputs).size !== inputs.length ||
    inputs.some(
      (name) =>
        typeof name !== "string" || !/^[a-z][a-z0-9_]{0,15}$/.test(name),
    ) ||
    !Array.isArray(assume) ||
    assume.length > 8
  ) {
    throw Error(
      "A scalar specification needs widths 8/16/32/64, up to eight named inputs and up to eight assumptions",
    );
  }
  const carriers = new Map(
    inputs.map((name) => [name, z3.BitVec.const(name, width)]),
  );
  let nodes = 0;
  function budget(depth) {
    if (++nodes > limits.nodes || depth > limits.depth)
      throw Error("Expression budget exceeded");
  }

  function bits(term, depth = 0) {
    budget(depth);
    if (carriers.has(term)) return carriers.get(term);
    if (typeof term === "string" && /^0x[0-9a-f]{1,16}$/i.test(term)) {
      const value = BigInt(term);
      if (value >= 1n << BigInt(width))
        throw Error("Constant exceeds selected width");
      return z3.BitVec.val(value, width);
    }
    if (!Array.isArray(term))
      throw Error(
        "Expected named carrier, hexadecimal constant or scalar operation",
      );
    const [op, lhs, rhs, otherwise] = term;
    if (
      typeof op === "string" &&
      Object.hasOwn(binaryOps, op) &&
      term.length === 3
    )
      return bits(lhs, depth + 1)[binaryOps[op]](bits(rhs, depth + 1));
    if (op === "notbits" && term.length === 2)
      return bits(lhs, depth + 1).not();
    if (op === "ite" && term.length === 4)
      return z3.If(
        condition(lhs, depth + 1),
        bits(rhs, depth + 1),
        bits(otherwise, depth + 1),
      );
    throw Error("Unsupported scalar expression or wrong operand count");
  }

  function condition(term, depth = 0) {
    budget(depth);
    if (!Array.isArray(term)) throw Error("Expected a predicate");
    const [op, lhs, rhs] = term;
    if (
      typeof op === "string" &&
      Object.hasOwn(comparisons, op) &&
      term.length === 3
    )
      return bits(lhs, depth + 1)[comparisons[op]](bits(rhs, depth + 1));
    if (op === "not" && term.length === 2)
      return z3.Not(condition(lhs, depth + 1));
    if (op === "both" && term.length === 3)
      return z3.And(condition(lhs, depth + 1), condition(rhs, depth + 1));
    if (op === "either" && term.length === 3)
      return z3.Or(condition(lhs, depth + 1), condition(rhs, depth + 1));
    throw Error("Unsupported predicate or wrong operand count");
  }

  function program(term, depth = 0) {
    budget(depth);
    if (Array.isArray(term) && term[0] === "branch" && term.length === 4) {
      return {
        condition: condition(term[1], depth + 1),
        predicate: structuredClone(term[1]),
        taken: program(term[2], depth + 1),
        other: program(term[3], depth + 1),
      };
    }
    if (Array.isArray(term) && term[0] === "return" && term.length === 2)
      return { result: bits(term[1], depth + 1), expression: structuredClone(term[1]) };
    throw Error("Expected a branch or return in the decision tree");
  }

  const assertions = assume.map((predicate) => condition(predicate));
  const solver = new z3.Solver();
  solver.set("timeout", limits.queryTimeoutMs);
  solver.set("rlimit", 120000);
  const witness = (model) =>
    Object.fromEntries(
      [...carriers].map(([name, variable]) => [
        name,
        hex(model.eval(variable, true).value()),
      ]),
    );
  // Capture the bounded, validated evidence before yielding to the solver.
  return { bits, program, solver, assertions, assume: structuredClone(assume), width, witness };
}

const scope =
  "Pure fixed-width bit-vector expressions. No guest memory, native execution or host state.";

export function compareExpressions(specification) {
  return withProofContext("ghost_proof", async (z3) => {
    const d = domain(z3, specification, ["left", "right"]);
    try {
      return await compareInDomain(d, specification);
    } finally {
      d.solver.release();
    }
  });
}

async function compareInDomain(d, specification) {
  const left = d.bits(specification.left);
  const right = d.bits(specification.right);
  const report = {
    solver: "Z3",
    scope,
    width: d.width,
    assumptions: d.assume,
    status: "inconclusive",
    diagnostics: [],
    counterexample: null,
  };
  const assumptions = await d.solver.check(...d.assertions);
  if (assumptions !== "sat") {
    report.diagnostics.push(
      assumptions === "unsat"
        ? "Assumptions admit no inputs"
        : "Assumption query returned unknown",
    );
    return report;
  }
  const unequal = await d.solver.check(...d.assertions, left.neq(right));
  if (unequal === "unsat") report.status = "proven-equivalent";
  else if (unequal === "sat") {
    const model = d.solver.model();
    report.status = "proven-different";
    report.counterexample = {
      inputs: d.witness(model),
      left: hex(model.eval(left, true).value()),
      right: hex(model.eval(right, true).value()),
    };
    model.release();
  } else
    report.diagnostics.push(
      "Inequality query returned unknown within solver resources",
    );
  return report;
}

export function exploreDecisionTree(specification) {
  return withProofContext("ghost_proof", async (z3) => {
    const d = domain(z3, specification, ["program", "strategy", "queryBudget"]);
    try {
      return await exploreInDomain(z3, d, specification);
    } finally {
      d.solver.release();
    }
  });
}

async function exploreInDomain(z3, d, specification) {
  const root = d.program(specification.program);
  const strategy = specification.strategy ?? "depth-first";
  const queryBudget = specification.queryBudget ?? limits.queries;
  if (
    !["depth-first", "breadth-first"].includes(strategy) ||
    !Number.isInteger(queryBudget) ||
    queryBudget < 1 ||
    queryBudget > limits.queries
  )
    throw Error(
      "Expected depth-first or breadth-first and a query budget between 1 and 64",
    );
  const pending = [{ node: root, clauses: [], conditions: [] }];
  const paths = [];
  let queries = 0;
  let unknown = 0;
  let pruned = 0;
  while (pending.length && queries < queryBudget) {
    const { node, clauses, conditions } =
      strategy === "depth-first" ? pending.pop() : pending.shift();
    queries++;
    const satisfiability = await d.solver.check(...d.assertions, ...clauses);
    if (satisfiability === "unsat") {
      pruned++;
      continue;
    }
    if (satisfiability === "unknown") {
      unknown++;
      continue;
    }
    if (node.result) {
      const model = d.solver.model();
      paths.push({
        conditions,
        resultExpression: node.expression,
        example: d.witness(model),
        result: hex(model.eval(node.result, true).value()),
      });
      model.release();
      continue;
    }
    const routes = [true, false].map((taken) => ({
      node: taken ? node.taken : node.other,
      clauses: [...clauses, taken ? node.condition : z3.Not(node.condition)],
      conditions: [...conditions, { predicate: node.predicate, taken }],
    }));
    pending.push(...(strategy === "depth-first" ? routes.reverse() : routes));
  }
  const emptyDomain = queries === 1 && pruned === 1;
  return {
    solver: "Z3",
    scope: emptyDomain ? scope + " Assumptions admit no inputs." : scope,
    width: d.width,
    assumptions: d.assume,
    strategy,
    status:
      pending.length || unknown || emptyDomain ? "inconclusive" : "complete-for-decision-tree",
    queries,
    unexploredRoots: pending.length,
    unknown,
    pruned,
    paths,
  };
}
