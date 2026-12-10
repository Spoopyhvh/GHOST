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
// These operations already have fixed-width operands in GhostCore's IR.
const modifiedArithmetic = new Map();
for (const base of ["add", "sub", "and", "or", "xor"]) {
  for (const modifier of ["lsl", "lsr"])
    modifiedArithmetic.set(base + "." + modifier, {base, modifier});
}
for (const base of ["add", "sub"]) {
  for (const modifier of ["uxtw", "sxtw"])
    modifiedArithmetic.set(base + "." + modifier, {base, modifier});
}
const extendedOps = new Set([...modifiedArithmetic.keys(), "extract.unsigned", "umaddl", "umsubl"]);
const effects = new Set([
  ...extendedOps,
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
  "select",
  "setcc8",
  "or8",
  "assemble.bytes",
  "store.bytes",
]);

const flagKinds = new Set(["subtract", "add", "arm-logical", "x86-logical"]);
const valueArities = new Map([
  ...Array.from(extendedOps, op => [op, 3]),
  ...[
    ...arithmetic.keys(),
    "ashr",
    "or8",
    "or.low8",
    "extract.byte",
    "frame.add32",
  ].map((op) => [op, 2]),
  ...[
    "copy",
    "sxtb",
    "sxth",
    "sxtw",
    "uxtb",
    "uxth",
    "uxtw",
    "load32",
    "load64",
    "store32",
    "store64",
  ].map((op) => [op, 1]),
  ["address.low32", 4],
  ["address.u64", 4],
  ["insert16", 3],
  ["select", 4],
  ["setcc8", 3],
]);

function validatePredicate(row, arch, taggedFlagsRequired) {
  const test = ["branch", "select", "setcc8"].includes(row.op);
  const tagged = [
    "predicateFlags",
    "predicateBits",
    "predicateArchitecture",
  ].some((key) => Object.hasOwn(row, key));
  if (!test && !tagged) return;
  if (
    !test ||
    !/^(?:eq|ne|[su](?:lt|le|gt|ge)|bit-(?:eq|ne))$/.test(row.predicate)
  )
    throw Error("Unsupported scalar predicate");
  const start = row.op === "select" ? 2 : row.op === "setcc8" ? 1 : 0;
  const flags =
    row.operands[start] === "cmp_l" && row.operands[start + 1] === "cmp_r";
  if (
    row.operands.length !== start + 2 ||
    (!flags && row.op !== "branch") ||
    (flags && row.predicate.startsWith("bit-"))
  )
    throw Error("Invalid scalar predicate operands");
  if (!tagged) {
    if (flags && (taggedFlagsRequired || row.op !== "branch"))
      throw Error("Scalar flag producer metadata is missing");
    return;
  }
  const kind = row.predicateFlags;
  if (
    !flags ||
    !flagKinds.has(kind) ||
    ![8, 32, 64].includes(row.predicateBits) ||
    !["arm64", "x86"].includes(row.predicateArchitecture) ||
    row.predicateArchitecture !== arch ||
    (kind === "arm-logical" && arch !== "arm64") ||
    (kind === "x86-logical" && arch !== "x86")
  )
    throw Error("Unsupported scalar flag producer metadata");
}

function validateExtended(row, arch, bits) {
  if (!extendedOps.has(row.op)) return;
  if ((row.op === "extract.unsigned" ? !arch : arch !== "arm64") ||
      ![32, 64].includes(bits) || row.operands.length !== 3 || row.writes.length !== 1)
    throw Error("Invalid extended scalar instruction");
  const count = (operand) => {
    if (!/^#(?:0|[1-9][0-9]?)$/.test(operand))
      throw Error("Invalid scalar immediate");
    return Number(operand.slice(1));
  };
  if (row.op === "extract.unsigned") {
    const offset = count(row.operands[1]), length = count(row.operands[2]);
    if (!length || offset + length > bits) throw Error("Invalid scalar bit field");
  } else if (modifiedArithmetic.has(row.op)) {
    const shift = count(row.operands[2]);
    const extendedWord = row.op.endsWith("xtw");
    if (shift >= bits || (extendedWord && (bits !== 64 || shift > 4)))
      throw Error("Invalid modified scalar operand");
  } else if (bits !== 64) throw Error("Widening multiply requires a 64-bit result");
}

function planWrites(row, width) {
  let values = row.writeEffects;
  if (row.op === "store.bytes" || row.op === "assemble.bytes") {
    const store = row.op === "store.bytes";
    const size = width / 8,
      memory = row.memoryAccess;
    const offset = memory?.entryRelativeOffset;
    if (
      memory?.object !== "local-stack" ||
      memory.representation !== "byte-ssa" ||
      memory.access !== (store ? "write" : "read") ||
      memory.bytes !== size ||
      !Number.isSafeInteger(offset) ||
      offset < -65536 ||
      offset >= 0 ||
      offset + size > 0 ||
      !["big", "little"].includes(memory.endian)
    )
      throw Error("Unsupported scalar byte-stack access");
    const slots = store ? row.writes : row.operands;
    if (
      slots.length !== size ||
      slots.some(
        (slot, i) =>
          slot !==
          "stack_byte_" +
            (-offset - (memory.endian === "big" ? size - i - 1 : i)),
      )
    )
      throw Error("Invalid scalar byte-stack layout");
    if (
      store &&
      (row.operands.length !== 1 ||
        !Array.isArray(values) ||
        values.some(
          (v, i) =>
            v?.op !== "extract.byte" ||
            v.valueBits !== width ||
            v.operands?.[0] !== row.operands[0] ||
            v.operands?.[1] !== "#" + 8 * i,
        ))
    )
      throw Error("Invalid scalar byte-stack write effect");
  }
  if (
    [
      "branch",
      "jump",
      "return",
      "nop",
      "frame.save",
      "frame.restore",
      "frame.establish",
      "stack.adjust",
    ].includes(row.op)
  ) {
    if (
      row.writes.length ||
      row.writeEffects !== undefined ||
      row.operands.length !==
        (row.op === "branch" ? 2 : row.op === "return" ? 1 : 0)
    )
      throw Error("Invalid scalar control or frame effects");
  } else if (!row.writes.length) throw Error("Missing scalar destination");
  if (values === undefined) {
    if (flagKinds.has(row.flags) || ["store.bytes", "or8"].includes(row.op))
      throw Error("Missing scalar write effects");
    if (row.op === "compare") {
      if (row.writes.join(",") !== "cmp_l,cmp_r" || row.operands.length !== 2)
        throw Error("Invalid scalar comparison outputs");
      values = row.writes.map((destination, index) => ({
        destination,
        op: "copy",
        operands: [row.operands[index]],
        valueBits: width,
      }));
    } else {
      if (row.writes.length > 1)
        throw Error("Multiple scalar outputs require explicit write effects");
      values = row.writes.map((destination) => ({
        destination,
        op: row.op,
        operands: row.operands,
        valueBits: width,
      }));
    }
  }
  if (
    !Array.isArray(values) ||
    values.length !== row.writes.length ||
    new Set(row.writes).size !== row.writes.length
  )
    throw Error("Invalid scalar write effect list");
  if (
    flagKinds.has(row.flags) &&
    (row.writes[0] !== "cmp_l" ||
      row.writes[1] !== "cmp_r" ||
      values.length > 3)
  )
    throw Error("Invalid scalar flag write effects");
  for (const [i, effect] of values.entries()) {
    if (
      !effect ||
      effect.destination !== row.writes[i] ||
      ![8, 32, 64].includes(effect.valueBits) ||
      !Array.isArray(effect.operands) ||
      !effect.operands.every((arg) => typeof arg === "string") ||
      effect.operands.length !==
        (effect.op === "assemble.bytes"
          ? effect.valueBits / 8
          : valueArities.get(effect.op))
    )
      throw Error("Unsupported scalar write effect");
  }
  return values;
}

const hex = (x) => "0x" + x.toString(16);
const normalize = (x, bits) => BigInt.asUintN(bits, x);
const encode = (row) =>
  Object.fromEntries([...row].map(([key, value]) => [key, hex(value)]));

export function compileScalar(report, address) {
  const fn = report.functions?.find((row) => row.address === address);
  if (fn?.semantic?.status !== "modeled")
    throw Error("Select the start of a fully modeled native scalar function");
  const rows = fn.semantic.ir.filter((row) => row.reachable);
  if (![32, 64].includes(fn.semantic.valueBits ?? 32))
    throw Error("Unsupported scalar projection width");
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
  const width = fn.semantic.valueBits ?? 32;
  const writesByAddress = new Map();
  const arch =
    report.info?.architecture === "arm64"
      ? "arm64"
      : ["x86_64", "x86", "i386"].includes(report.info?.architecture)
        ? "x86"
        : null;
  const taggedFlagsRequired =
    parseInt(report.info?.engineRevision, 10) >= 9 ||
    rows.some(
      (row) =>
        row.writeEffects !== undefined || row.predicateFlags !== undefined,
    );
  for (const row of rows) {
    validatePredicate(row, arch, taggedFlagsRequired);
    const bits = row.valueBits ?? width;
    validateExtended(row, arch, bits);
    const writes = planWrites(row, bits);
    for (const effect of writes) {
      if ((extendedOps.has(effect.op) || extendedOps.has(row.op)) &&
          (effect.op !== row.op || effect.valueBits !== bits ||
           effect.operands.length !== row.operands.length ||
           !effect.operands.every((operand, i) => operand === row.operands[i])))
        throw Error("Inconsistent extended scalar write effect");
    }
    writesByAddress.set(row.address, writes);
  }
  return {
    address,
    operations,
    instructions,
    writesByAddress,
    inputs: fn.semantic.inputs,
    width,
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

function predicate(row, a, b, width) {
  const relation = row.predicate;
  if (relation === "bit-eq" || relation === "bit-ne") {
    if (b >= BigInt(width)) throw Error("Invalid scalar bit-test position");
    return ((a >> b) & 1n) === (relation === "bit-eq" ? 0n : 1n);
  }
  if (row.predicateFlags && row.predicateFlags !== "subtract") {
    const addition = row.predicateFlags === "add";
    const sum = addition ? a + b : a;
    const zero = normalize(sum, width) === 0n;
    const carry = addition && sum !== normalize(sum, width);
    const borrow = row.predicateArchitecture === "arm64" ? !carry : carry;
    // N xor V on addition compares the mathematical signed sum to zero.
    const less = relation.startsWith("s")
      ? BigInt.asIntN(width, a) + (addition ? BigInt.asIntN(width, b) : 0n) < 0n
      : borrow;
    if (relation === "eq") return zero;
    if (relation === "ne") return !zero;
    if (relation.endsWith("lt")) return less;
    if (relation.endsWith("le")) return less || zero;
    if (relation.endsWith("ge")) return !less;
    return !less && !zero;
  }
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
  if (
    (["shl", "shr", "ashr", "extract.byte"].includes(op) &&
      b >= BigInt(width)) ||
    (op === "insert16" && c >= BigInt(width))
  )
    throw Error("Invalid scalar shift count");
  const modified = modifiedArithmetic.get(op);
  if (modified) {
    const {base, modifier} = modified;
    let operand = b;
    if (modifier === "sxtw") operand = BigInt.asIntN(32, b);
    if (modifier === "uxtw") operand = BigInt.asUintN(32, b);
    operand = modifier === "lsr" ? operand >> c : operand << c;
    return arithmetic.get(base)(a, operand);
  }
  if (op === "extract.unsigned") return (a >> b) & ((1n << c) - 1n);
  if (op === "umaddl" || op === "umsubl") {
    const product = BigInt.asUintN(32, a) * BigInt.asUintN(32, b);
    return op === "umaddl" ? c + product : c - product;
  }
  if (op === "or8") return a | (b & 255n);
  if (op === "or.low8") return (a | b) & 255n;
  if (op === "extract.byte") return (a >> b) & 255n;
  if (op === "assemble.bytes")
    return values.reduce(
      (n, byte, index) => n | ((byte & 255n) << BigInt(8 * index)),
      0n,
    );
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

  #expression(op, operands, width, value, metadata) {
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
      ...metadata,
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
    const read = (operand, bits) => {
      if (operand.startsWith("#")) {
        const value = normalize(BigInt(operand.slice(1)), bits);
        return {
          value,
          expression: this.#expression("constant", [], bits, hex(value)),
        };
      }
      const value = this.#values.get(operand);
      if (value === undefined)
        throw Error("Uninitialized scalar carrier " + operand);
      let expression = this.#expressions.get(operand);
      if (this.#symbolic) {
        const previousBits = this.#nodes[expression].width;
        if (previousBits !== bits)
          expression = this.#expression(
            bits < previousBits ? "truncate" : "zero-extend",
            [expression],
            bits,
          );
      }
      return { value: normalize(value, bits), expression };
    };
    const address = this.#pc;
    let next = hex(BigInt(address) + BigInt(instruction.size));
    const changes = {};
    let condition;
    if (["branch", "select", "setcc8"].includes(row.op)) {
      const bits = row.predicateBits ?? width;
      const [left, right] = row.operands
        .slice(-2)
        .map((key) => read(key, bits));
      condition = {
        taken: predicate(row, left.value, right.value, bits),
        expression: this.#expression(
          row.predicate,
          [left.expression, right.expression],
          1,
          undefined,
          {
            operandWidth: bits,
            ...(row.predicateFlags
              ? {
                  predicateFlags: row.predicateFlags,
                  predicateArchitecture: row.predicateArchitecture,
                }
              : {}),
          },
        ),
      };
    }
    // Every RHS reads pre-instruction values, even when another write targets
    // the same register that supplied an operand (e.g. ADD rax,rsi).
    const pending = this.#program.writesByAddress.get(address).map((effect) => {
      const bits = effect.valueBits;
      let value, expression;
      if (effect.op === "select" || effect.op === "setcc8") {
        if (!condition || effect.op !== row.op)
          throw Error("Invalid conditional write effect");
        const alternatives = effect.operands
          .slice(0, effect.op === "select" ? 2 : 1)
          .map((key) => read(key, bits));
        value =
          effect.op === "select"
            ? alternatives[condition.taken ? 0 : 1].value
            : (alternatives[0].value & ~255n) | BigInt(condition.taken);
        expression = this.#expression(
          effect.op,
          [
            condition.expression,
            ...alternatives.map((item) => item.expression),
          ],
          bits,
        );
      } else {
        const args = effect.operands.map((key) => read(key, bits));
        value = compute(
          effect.op,
          args.map((item) => item.value),
          bits,
        );
        expression = this.#expression(
          effect.op,
          args.map((item) => item.expression),
          bits,
        );
      }
      return {
        key: effect.destination,
        value: normalize(value, bits),
        expression,
      };
    });
    for (const { key, value, expression } of pending) {
      changes[key] = {
        before: this.#values.has(key) ? hex(this.#values.get(key)) : null,
        after: hex(value),
      };
      this.#values.set(key, value);
      this.#expressions.set(key, expression);
    }
    if (row.op === "return") {
      const result = read(row.operands[0], width);
      this.#status = "returned";
      this.#result = hex(result.value);
      this.#resultExpression = result.expression;
      next = null;
    } else if (row.op === "branch" || row.op === "jump") {
      if (row.op === "branch")
        this.#pcs.push({
          address,
          taken: condition.taken,
          ...(this.#symbolic ? { condition: condition.expression } : {}),
        });
      if (row.op === "jump" || condition.taken) next = instruction.target;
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
