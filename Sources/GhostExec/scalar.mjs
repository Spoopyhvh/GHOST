const arithmetic = new Map(
  Object.entries({
    add: (x, y) => x + y,
    sub: (x, y) => x - y,
    mul: (x, y) => x * y,
    and: (x, y) => x & y,
    or: (x, y) => x | y,
    xor: (x, y) => x ^ y,
    shl: (x, y) => x << y,
    shr: (x, y) => x >> y,
  }),
);
const effects = new Set([
  ...arithmetic.keys(),
  "ashr",
  "address.low32",
  "address.u64",
  "copy",
  "compare",
  "return",
  "jump",
  "branch",
  "nop",
  "stack.adjust",
  "frame.save",
  "frame.establish",
  "frame.restore",
  "load32",
  "load64",
  "store32",
  "store64",
  "frame.add32",
  "sxtb",
  "sxth",
  "sxtw",
  "uxtb",
  "uxth",
  "uxtw",
  "insert16",
]);

const hex = (x) => "0x" + x.toString(16);
const normalize = (x, bits) => BigInt.asUintN(bits, x);
const encode = (row) =>
  Object.fromEntries([...row].map(([key, value]) => [key, hex(value)]));

export function compileScalar(report, address) {
  const fn = report.functions?.find((row) => row.address === address);
  if (fn?.semantic?.status !== "modeled")
    throw Error("Select the start of a fully modeled native scalar function");
  const rows = fn.semantic.ir.filter((row) => row.reachable);
  const operations = new Map(rows.map((row) => [row.address, row]));
  const instructions = new Map(
    report.instructions
      .filter((row) => operations.has(row.address))
      .map((row) => [row.address, row]),
  );
  if (
    !operations.has(address) ||
    rows.some(
      (row) =>
        !effects.has(row.op) ||
        (row.valueBits != null && ![32, 64].includes(row.valueBits)),
    )
  )
    throw Error("Function has operations outside the scalar runtime");
  return {
    address,
    operations,
    instructions,
    inputs: fn.semantic.inputs,
    width: fn.semantic.valueBits ?? 32,
    name: fn.name,
  };
}

const comparison = {
  eq: (x, y) => x === y,
  ne: (x, y) => x !== y,
  lt: (x, y) => x < y,
  le: (x, y) => x <= y,
  gt: (x, y) => x > y,
  ge: (x, y) => x >= y,
};

function predicate(relation, a, b, width) {
  if (relation.startsWith("s")) {
    a = BigInt.asIntN(width, a);
    b = BigInt.asIntN(width, b);
  }
  const op = ["eq", "ne"].includes(relation) ? relation : relation.slice(1);
  if (!comparison[op]) throw Error("Unsupported predicate " + relation);
  return comparison[op](a, b);
}

function compute(op, values, width) {
  const [a, b, c, d] = values;
  if (arithmetic.has(op)) return arithmetic.get(op)(a, b);
  if (op === "insert16") return (a & ~(0xffffn << c)) | (b << c);
  if (op === "ashr") return BigInt.asIntN(width, a) >> b;
  if (op === "address.low32" || op === "address.u64") return a + b * c + d;
  if (op === "frame.add32") return a + b;
  if (["copy", "load32", "load64", "store32", "store64"].includes(op)) return a;
  if (/^[su]xt[bhw]$/.test(op)) {
    const bits = { b: 8, h: 16, w: 32 }[op.at(-1)];
    return op[0] === "u" ? normalize(a, bits) : BigInt.asIntN(bits, a);
  }
  throw Error("Unsupported value operation " + op);
}

export class ScalarMachine {
  #program;
  #values = new Map();
  #expressions = new Map();
  #symbolic;
  #nodes = [];
  #history = [];
  #pcs = [];
  #steps = 0;
  #status = "ready";
  #pc;
  #result = null;
  #resultExpression = null;
  #restorations = 0;
  #checkpoints = [];

  constructor(program, values, { symbolic = false } = {}) {
    this.#program = program;
    this.#symbolic = symbolic;
    this.#pc = program.address;
    if (
      !values ||
      typeof values !== "object" ||
      Array.isArray(values) ||
      Object.keys(values).length !== program.inputs.length
    )
      throw Error("Supply exactly the observed input carriers");
    for (const key of program.inputs) {
      const value = values[key];
      if (
        typeof value !== "string" ||
        !/^0x[0-9a-f]{1,16}$/i.test(value) ||
        BigInt(value) >= 1n << BigInt(program.width)
      )
        throw Error("Expected a width-bounded hexadecimal value for " + key);
      this.#values.set(key, BigInt(value));
      this.#expressions.set(
        key,
        this.#expression("input", [], program.width, key),
      );
    }
  }

  #expression(op, operands, width, value) {
    if (!this.#symbolic) return null;
    if (this.#nodes.length >= 2048)
      throw Error("Symbolic expression limit reached");
    const id = this.#nodes.length;
    this.#nodes.push({
      id,
      op,
      operands,
      width,
      ...(value === undefined ? {} : { value }),
    });
    return id;
  }

  get pc() {
    return this.#pc;
  }
  get status() {
    return this.#status;
  }
  get stepCount() {
    return this.#steps;
  }

  snapshot() {
    return {
      pc: this.#pc,
      status: this.#status,
      steps: this.#steps,
      restorations: this.#restorations,
      registers: encode(this.#values),
      trace: this.#history.slice(),
      result: this.#result,
      branches: this.#pcs.slice(),
      expressions: this.#nodes.slice(),
      resultExpression: this.#resultExpression,
    };
  }

  createCheckpoint() {
    if (this.#checkpoints.length >= 8) throw Error("Checkpoint limit reached");
    return (
      this.#checkpoints.push({
        pc: this.#pc,
        status: this.#status,
        result: this.#result,
        values: new Map(this.#values),
        expressions: new Map(this.#expressions),
        resultExpression: this.#resultExpression,
      }) - 1
    );
  }

  restoreCheckpoint(index) {
    const saved = this.#checkpoints[index];
    if (!Number.isInteger(index) || !saved) throw Error("Unknown checkpoint");
    this.#pc = saved.pc;
    this.#status = saved.status;
    this.#result = saved.result;
    this.#values = new Map(saved.values);
    this.#expressions = new Map(saved.expressions);
    this.#resultExpression = saved.resultExpression;
    this.#restorations++;
  }

  step() {
    if (this.#status === "returned") return;
    if (this.#steps >= 1024) throw Error("Cumulative step limit reached");
    const row = this.#program.operations.get(this.#pc);
    if (!row) throw Error("Transfer outside modeled function");
    const instruction = this.#program.instructions.get(this.#pc);
    if (!instruction) throw Error("Instruction provenance missing");
    const width = row.valueBits ?? this.#program.width;
    const values = row.operands.map((operand) => {
      const value = operand.startsWith("#")
        ? BigInt(operand.slice(1))
        : this.#values.get(operand);
      if (value === undefined)
        throw Error("Uninitialized scalar carrier " + operand);
      return normalize(value, width);
    });
    const operands = row.operands.map((operand, i) =>
      operand.startsWith("#")
        ? this.#expression("constant", [], width, hex(values[i]))
        : this.#expressions.get(operand),
    );
    const address = this.#pc;
    let next = hex(BigInt(address) + BigInt(instruction.size));
    const changes = {};
    const write = (key, value, expression) => {
      const encoded = normalize(value, width);
      changes[key] = {
        before: this.#values.has(key) ? hex(this.#values.get(key)) : null,
        after: hex(encoded),
      };
      this.#values.set(key, encoded);
      this.#expressions.set(key, expression);
    };
    if (row.op === "compare") {
      row.writes.forEach((key, index) =>
        write(key, values[index], operands[index]),
      );
    } else if (row.op === "return") {
      this.#status = "returned";
      this.#result = hex(values[0]);
      this.#resultExpression = operands[0];
      next = null;
    } else if (row.op === "branch" || row.op === "jump") {
      const taken =
        row.op === "jump" || predicate(row.predicate, ...values, width);
      if (row.op === "branch")
        this.#pcs.push({
          address,
          taken,
          ...(this.#symbolic
            ? { condition: this.#expression(row.predicate, operands, width) }
            : {}),
        });
      if (taken) next = instruction.target;
    } else if (row.writes.length === 1) {
      const value = compute(row.op, values, width);
      write(row.writes[0], value, this.#expression(row.op, operands, width));
    } else if (row.writes.length > 1) {
      throw Error("Unsupported scalar side effect");
    }
    const memory = [
      ...row.operands
        .filter((key) => key.startsWith("stack_"))
        .map((slot) => ({ slot, access: "read" })),
      ...row.writes
        .filter((key) => key.startsWith("stack_"))
        .map((slot) => ({ slot, access: "write" })),
    ];
    this.#history.push({ address, op: row.op, next, changes, memory });
    this.#steps++;
    this.#pc = next;
  }

  run(budget, breakpoint = null) {
    if (!Number.isInteger(budget) || budget < 1 || budget > 1024)
      throw Error("Invalid step limit");
    while (
      this.#status !== "returned" &&
      this.#steps < budget &&
      this.#pc !== breakpoint
    )
      this.step();
    if (this.#status !== "returned")
      this.#status = this.#pc === breakpoint ? "breakpoint" : "step-limit";
    return this.snapshot();
  }
}

export function exploreScalar(program, domains, stepBudget) {
  if (
    program.inputs.length > 4 ||
    Object.keys(domains).length !== program.inputs.length
  )
    throw Error("Expected up to four named finite input domains");
  let count = 1;
  for (const key of program.inputs) {
    if (
      !Array.isArray(domains[key]) ||
      !domains[key].length ||
      domains[key].length > 128 ||
      new Set(domains[key]).size !== domains[key].length
    )
      throw Error("Provide 1 to 128 distinct values per input");
    count *= domains[key].length;
  }
  if (count > 4096) throw Error("Cartesian input domain limit is 4,096");
  const paths = new Map();
  let complete = 0,
    exhausted = 0,
    remaining = 65536;
  for (let i = 0; i < count && remaining > 0; i++) {
    let index = i;
    const inputs = {};
    for (const key of program.inputs) {
      const values = domains[key];
      inputs[key] = values[index % values.length];
      index = Math.floor(index / values.length);
    }
    const machine = new ScalarMachine(program, inputs, { symbolic: true });
    let run;
    try {
      run = machine.run(Math.min(remaining, stepBudget));
    } catch (error) {
      if (error.message !== "Symbolic expression limit reached") throw error;
      exhausted++;
      remaining -= machine.stepCount;
      continue;
    }
    remaining -= run.steps;
    if (run.status !== "returned") {
      exhausted++;
      continue;
    }
    complete++;
    const branchVector = run.branches
      .map((branch) => branch.address + ":" + branch.taken)
      .join(",");
    if (paths.has(branchVector)) paths.get(branchVector).count++;
    else
      paths.set(branchVector, {
        count: 1,
        example: inputs,
        result: run.result,
        resultExpression: run.resultExpression,
        constraints: run.branches,
        expressions: run.expressions,
      });
  }
  return {
    count,
    complete,
    exhausted,
    unvisited: count - complete - exhausted,
    paths: Array.from(paths.values()),
    status: complete === count ? "complete-on-domain" : "budget",
    scope:
      "Exact concrete feasibility for the supplied finite domain. Expressions describe the modeled scalar projection.",
  };
}
