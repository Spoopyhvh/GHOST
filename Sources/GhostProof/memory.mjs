import {
  bitOperators,
  comparisons,
  limits,
  parseMemorySpec,
} from "./memory-spec.mjs";
import { InvalidMemoryAccess, replayMemory } from "./memory-replay.mjs";
import { withProofContext } from "./runtime.mjs";

const hex = (value) => "0x" + value.toString(16);
const scope =
  "Finite named arrays and fixed-width scalar data transformations in an authored specification";

function symbolic(z3, domain) {
  const width = domain.width;
  const sort = z3.BitVec.sort(width);
  const scalar = new Map(
    domain.inputs.map((name) => [
      name,
      z3.BitVec.const("value_" + name, width),
    ]),
  );
  const arrays = new Map(
    Object.keys(domain.arrays).map((name) => [
      name,
      z3.Array.const("array_" + name, sort, sort),
    ]),
  );
  const bv = (value) => z3.BitVec.val(value, width);
  const violations = [];
  const truth = z3.Bool.val(true);

  function checkBounds(index, length, guard) {
    violations.push(z3.And(guard, z3.Not(index.ult(bv(length)))));
  }

  function compile(term, guard = truth) {
    const op = term.op;
    const sub = (expression) => compile(expression, guard);
    if (Object.hasOwn(bitOperators, op))
      return sub(term.left)[bitOperators[op]](sub(term.right));
    if (Object.hasOwn(comparisons, op))
      return sub(term.left)[comparisons[op]](sub(term.right));
    switch (op) {
      case "input":
        return scalar.get(term.name);
      case "literal":
        return bv(term.value);
      case "object":
        return arrays.get(term.name);
      case "notbits":
        return sub(term.inner).not();
      case "not":
        return z3.Not(sub(term.inner));
      case "both":
        return z3.And(sub(term.left), sub(term.right));
      case "either":
        return z3.Or(sub(term.left), sub(term.right));
      case "in-bounds":
        return sub(term.index).ult(bv(term.length));
      case "fill":
        return z3.Array.K(sort, sub(term.value));
      case "ite": {
        const condition = sub(term.condition);
        const yes = compile(term.yes, z3.And(guard, condition));
        const no = compile(term.no, z3.And(guard, z3.Not(condition)));
        return z3.If(condition, yes, no);
      }
      case "load":
      case "store": {
        const memory = sub(term.memory);
        const index = sub(term.index);
        checkBounds(index, term.length, guard);
        return op === "load"
          ? memory.select(index)
          : memory.store(index, sub(term.value));
      }
      default:
        throw Error("Unknown typed memory expression");
    }
  }

  function output(side) {
    return {
      value: side.value ? compile(side.value) : null,
      memory: Object.fromEntries(
        side.ports.map((port) => [port, compile(side.memory[port])]),
      ),
    };
  }
  const assertions = domain.assumptions.map((term) => compile(term));
  const left = output(domain.left);
  const right = output(domain.right);
  const aliasChecks = domain.aliases.map((query) => {
    const a = compile(query.left.index);
    const b = compile(query.right.index);
    checkBounds(a, query.left.length, truth);
    checkBounds(b, query.right.length, truth);
    return query.left.object === query.right.object ? a.eq(b) : null;
  });
  const differences = [];
  if (left.value) differences.push(left.value.neq(right.value));
  for (const port of domain.left.ports) {
    for (let i = 0; i < domain.left.memory[port].length; i++)
      differences.push(
        left.memory[port].select(bv(i)).neq(right.memory[port].select(bv(i))),
      );
  }

  function readModel(model, expression) {
    const value = model.eval(expression, true).value();
    if (typeof value !== "bigint")
      throw Error("Z3 did not return a concrete bit-vector");
    return hex(value);
  }
  const cells = (length, evaluate) =>
    Array.from({ length }, (_, index) => evaluate(bv(index)));
  function witness(model) {
    return {
      inputs: Object.fromEntries(
        [...scalar].map(([name, expression]) => [
          name,
          readModel(model, expression),
        ]),
      ),
      arrays: Object.fromEntries(
        [...arrays].map(([name, array]) => [
          name,
          cells(domain.arrays[name], (position) =>
            readModel(model, array.select(position)),
          ),
        ]),
      ),
    };
  }
  function readOutput(model, side) {
    return {
      value: side.value ? readModel(model, side.value) : null,
      memory: Object.fromEntries(
        domain.left.ports.map((port) => [
          port,
          cells(domain.left.memory[port].length, (index) =>
            readModel(model, side.memory[port].select(index)),
          ),
        ]),
      ),
    };
  }
  return {
    assertions,
    violations,
    differences,
    aliasChecks,
    left,
    right,
    witness,
    readOutput,
  };
}

export async function compareMemory(specification) {
  const domain = parseMemorySpec(specification);
  return withProofContext("ghost_memory", async (z3) => {
    const model = symbolic(z3, domain);
    const solver = new z3.Solver();
    try {
      return await compareWithSolver(z3, domain, model, solver);
    } finally {
      solver.release();
    }
  });
}

async function compareWithSolver(z3, domain, model, solver) {
  solver.set("timeout", limits.solverTimeoutMs);
  solver.set("rlimit", limits.solverResourceLimit);
  solver.add(...model.assertions);

  const report = {
    solver: "Z3",
    scope,
    model: "ghost-finite-arrays/v1",
    width: domain.width,
    arrays: domain.arrays,
    assumptions: domain.assume,
    limits,
    checksPerformed: 0,
    status: "inconclusive",
    diagnostics: [],
    aliases: [],
    invalidAccess: null,
    counterexample: null,
  };
  function query(...conditions) {
    report.checksPerformed++;
    return solver.check(...conditions);
  }
  function diagnose(code, message) {
    report.diagnostics.push({ code, message });
    return report;
  }
  const validAssumptions = await query();
  if (validAssumptions === "unsat")
    return diagnose("inconsistent-assumptions", "Assumptions admit no inputs");
  if (validAssumptions !== "sat")
    return diagnose(
      "assumption-query-unknown",
      "Z3 did not settle satisfiability of the assumptions",
    );

  if (model.violations.length) {
    const invalid = await query(z3.Or(...model.violations));
    if (invalid === "sat") {
      try {
        const witness = model.witness(solver.model());
        try {
          replayMemory(domain, witness.inputs, witness.arrays);
        } catch (error) {
          if (!(error instanceof InvalidMemoryAccess)) throw error;
          report.invalidAccess = {
            ...witness,
            location: error.location,
            index: error.index,
            length: error.length,
          };
        }
      } catch {
        return diagnose(
          "witness-replay-failed",
          "Concrete replay did not validate the bounds model",
        );
      }
      if (!report.invalidAccess)
        return diagnose(
          "witness-replay-failed",
          "Concrete replay did not reproduce an invalid index",
        );
      return diagnose(
        "unproved-bounds",
        "The assumptions permit an out-of-bounds operation",
      );
    }
    if (invalid !== "unsat")
      return diagnose(
        "bounds-query-unknown",
        "Z3 did not establish in-bounds access under the assumptions",
      );
  }

  const unequal = await query(z3.Or(...model.differences));
  if (unequal === "unsat") report.status = "proven-equivalent";
  else if (unequal === "sat") {
    try {
      const solution = solver.model();
      const witness = model.witness(solution);
      const replay = replayMemory(domain, witness.inputs, witness.arrays);
      if (
        !replay.differences.length ||
        JSON.stringify(model.readOutput(solution, model.left)) !==
          JSON.stringify(replay.left) ||
        JSON.stringify(model.readOutput(solution, model.right)) !==
          JSON.stringify(replay.right)
      )
        return diagnose(
          "witness-replay-failed",
          "Concrete replay did not confirm the solver's observable differences",
        );

      report.status = "proven-different";
      report.counterexample = {
        ...witness,
        left: replay.left,
        right: replay.right,
        differences: replay.differences,
        replayVerified: true,
      };
    } catch {
      return diagnose(
        "witness-replay-failed",
        "Concrete replay did not validate the inequality model",
      );
    }
  } else
    diagnose(
      "equivalence-query-unknown",
      "Z3 did not establish equivalence within the resource limits",
    );

  for (let i = 0; i < model.aliasChecks.length; i++) {
    const test = model.aliasChecks[i];
    const leftObject = domain.aliases[i].left.object;
    const rightObject = domain.aliases[i].right.object;
    let status = "disjoint";
    if (test !== null) {
      const overlap = await query(test);
      if (overlap !== "unsat") {
        const separate = await query(z3.Not(test));
        status =
          separate === "unsat"
            ? "must-alias"
            : overlap === "sat" && separate === "sat"
              ? "may-alias"
              : "unknown";
      }
    }
    report.aliases.push({ query: i, leftObject, rightObject, status });
  }
  return report;
}
