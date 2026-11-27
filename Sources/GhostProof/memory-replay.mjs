export class InvalidMemoryAccess extends Error {
  constructor(location, index, length) {
    super(location + " uses an index outside its finite array");
    this.location = location;
    this.index = index;
    this.length = length;
  }
}

const hex = (value) => "0x" + value.toString(16);

export function replayMemory(domain, inputs, arrays) {
  const width = domain.width;
  const unsigned = (n) => BigInt.asUintN(width, n);
  const signed = (n) => BigInt.asIntN(width, n);
  const shiftWidth = BigInt(width);
  const memory = Object.fromEntries(
    Object.entries(arrays).map(([name, cells]) => [name, cells.map(BigInt)]),
  );
  const checkedIndex = (term, index) => {
    if (index >= BigInt(term.length))
      throw new InvalidMemoryAccess(term.location, hex(index), term.length);
    return Number(index);
  };

  function evaluate(term) {
    const op = term.op;
    switch (op) {
      case "input":
        return BigInt(inputs[term.name]);
      case "literal":
        return term.value;
      case "object":
        return memory[term.name];
      case "notbits":
        return unsigned(~evaluate(term.inner));
      case "not":
        return !evaluate(term.inner);
      case "ite":
        return evaluate(term.condition)
          ? evaluate(term.yes)
          : evaluate(term.no);
      case "fill":
        return Array(term.length).fill(evaluate(term.value));
      case "in-bounds":
        return evaluate(term.index) < BigInt(term.length);
      case "load": {
        const cells = evaluate(term.memory);
        const index = checkedIndex(term, evaluate(term.index));
        return cells[index];
      }
      case "store": {
        const cells = [...evaluate(term.memory)];
        const index = checkedIndex(term, evaluate(term.index));
        cells[index] = evaluate(term.value);
        return cells;
      }
    }
    const a = evaluate(term.left);
    const b = evaluate(term.right);
    switch (op) {
      case "add":
        return unsigned(a + b);
      case "sub":
        return unsigned(a - b);
      case "mul":
        return unsigned(a * b);
      case "and":
        return a & b;
      case "or":
        return a | b;
      case "xor":
        return a ^ b;
      case "shl":
        return b >= shiftWidth ? 0n : unsigned(a << b);
      case "lshr":
        return b >= shiftWidth ? 0n : a >> b;
      case "ashr":
        return unsigned(signed(a) >> (b >= shiftWidth ? shiftWidth : b));
      case "eq":
        return a === b;
      case "ne":
        return a !== b;
      case "ult":
        return a < b;
      case "ule":
        return a <= b;
      case "slt":
        return signed(a) < signed(b);
      case "sle":
        return signed(a) <= signed(b);
      case "both":
        return a && b;
      case "either":
        return a || b;
      default:
        throw Error("Cannot replay an unsupported expression");
    }
  }

  if (!domain.assumptions.every(evaluate))
    throw Error("Solver witness fails the concrete assumption check");
  function output(side) {
    const value = side.value ? hex(evaluate(side.value)) : null;
    return {
      value,
      memory: Object.fromEntries(
        side.ports.map((port) => [port, evaluate(side.memory[port]).map(hex)]),
      ),
    };
  }
  const left = output(domain.left);
  const right = output(domain.right);
  const aliases = domain.aliases.map((query) => {
    const a = checkedIndex(query.left, evaluate(query.left.index));
    const b = checkedIndex(query.right, evaluate(query.right.index));
    return {
      leftIndex: hex(BigInt(a)),
      rightIndex: hex(BigInt(b)),
      overlap: query.left.object === query.right.object && a === b,
    };
  });
  const differences = [];
  if (left.value !== right.value)
    differences.push({ kind: "value", left: left.value, right: right.value });
  for (const port of domain.left.ports) {
    left.memory[port].forEach((value, index) => {
      if (value !== right.memory[port][index])
        differences.push({
          kind: "memory",
          port,
          index,
          left: value,
          right: right.memory[port][index],
        });
    });
  }
  return { left, right, aliases, differences };
}
