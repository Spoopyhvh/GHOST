export const limits = Object.freeze({
  inputs: 8,
  objects: 4,
  cellsPerObject: 32,
  observedCells: 64,
  expressions: 384,
  depth: 20,
  assumptions: 8,
  aliases: 8,
  solverTimeoutMs: 175,
  solverResourceLimit: 200000,
});
export const widths = [8, 16, 32, 64];

export const bitOperators = {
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
export const comparisons = {
  eq: "eq",
  ne: "neq",
  ult: "ult",
  ule: "ule",
  slt: "slt",
  sle: "sle",
};

const namePattern = /^[a-z][a-z0-9_]{0,15}$/;
const hexPattern = /^0x[0-9a-f]{1,16}$/i;

function record(source, path, allowed) {
  if (
    source === null ||
    typeof source !== "object" ||
    Array.isArray(source) ||
    (Object.getPrototypeOf(source) !== Object.prototype &&
      Object.getPrototypeOf(source) !== null)
  )
    throw Error(path + " must be an object");
  if (allowed && Object.keys(source).some((name) => !allowed.includes(name)))
    throw Error(path + " contains an unsupported field");
  return source;
}

function names(items, path) {
  if (
    items.length > limits.inputs ||
    items.some((name) => typeof name !== "string" || !namePattern.test(name))
  )
    throw Error(path + " needs bounded scalar identifiers");
  return items.sort();
}

export function parseMemorySpec(spec) {
  record(spec, "spec", [
    "width",
    "inputs",
    "arrays",
    "assume",
    "left",
    "right",
    "aliases",
  ]);
  if (!widths.includes(spec.width))
    throw Error("Expected width 8, 16, 32 or 64");
  const width = spec.width;
  if (
    !Array.isArray(spec.inputs) ||
    new Set(spec.inputs).size !== spec.inputs.length
  )
    throw Error("Inputs must be unique scalar identifiers");
  const inputs = names([...spec.inputs], "inputs");
  const arrays = record(spec.arrays, "arrays");
  const objects = names(Object.keys(arrays), "arrays");
  if (!objects.length || objects.length > limits.objects)
    throw Error("Expected one to four named finite arrays");
  if (
    objects.some(
      (name) =>
        inputs.includes(name) ||
        !Number.isInteger(arrays[name]) ||
        arrays[name] < 1 ||
        arrays[name] > limits.cellsPerObject,
    )
  )
    throw Error(
      "Array names must differ from scalar inputs, with lengths from 1 to 32",
    );

  let expressions = 0;
  function parse(raw, kind, location, depth = 0, allowAccess = true) {
    if (++expressions > limits.expressions || depth > limits.depth)
      throw Error("Memory expression budget exceeded");
    const invalid = () => {
      throw Error(location + " is not a supported " + kind + " expression");
    };
    function namedObject(name) {
      if (typeof name !== "string" || !Object.hasOwn(arrays, name))
        throw Error(location + " needs a declared array name");
      return arrays[name];
    }
    if (kind === "bits" && typeof raw === "string") {
      if (inputs.includes(raw)) return { op: "input", name: raw };
      if (!hexPattern.test(raw)) return invalid();
      const value = BigInt(raw);
      if (value >= 1n << BigInt(width))
        throw Error(location + " constant exceeds width");
      return { op: "literal", value };
    }
    if (kind === "memory" && typeof raw === "string")
      return { op: "object", name: raw, length: namedObject(raw) };
    if (!Array.isArray(raw)) return invalid();
    const op = raw[0];
    if (typeof op !== "string") return invalid();
    const operand = (index, expected) =>
      parse(
        raw[index],
        expected,
        location + "[" + index + "]",
        depth + 1,
        allowAccess,
      );

    if (kind === "bits") {
      if (raw.length === 3 && Object.hasOwn(bitOperators, op))
        return { op, left: operand(1, "bits"), right: operand(2, "bits") };
      if (op === "notbits" && raw.length === 2)
        return { op, inner: operand(1, "bits") };
      if (op === "load" && raw.length === 3 && allowAccess) {
        const memory = operand(1, "memory");
        return {
          op,
          memory,
          index: operand(2, "bits"),
          length: memory.length,
          location,
        };
      }
    } else if (kind === "predicate") {
      if (raw.length === 3 && Object.hasOwn(comparisons, op))
        return { op, left: operand(1, "bits"), right: operand(2, "bits") };
      if (op === "not" && raw.length === 2)
        return { op, inner: operand(1, "predicate") };
      if ((op === "both" || op === "either") && raw.length === 3)
        return {
          op,
          left: operand(1, "predicate"),
          right: operand(2, "predicate"),
        };
      if (op === "in-bounds" && raw.length === 3)
        return { op, length: namedObject(raw[1]), index: operand(2, "bits") };
    } else if (kind === "memory") {
      if (op === "store" && raw.length === 4 && allowAccess) {
        const memory = operand(1, "memory");
        return {
          op,
          memory,
          index: operand(2, "bits"),
          value: operand(3, "bits"),
          length: memory.length,
          location,
        };
      }
      if (op === "fill" && raw.length === 3)
        return { op, length: namedObject(raw[1]), value: operand(2, "bits") };
    }
    if (op === "ite" && raw.length === 4) {
      const condition = operand(1, "predicate");
      const yes = operand(2, kind);
      const no = operand(3, kind);
      if (yes.length !== no.length && kind === "memory")
        throw Error(location + " conditional arrays need identical lengths");
      return { op, condition, yes, no, length: yes.length };
    }
    return invalid();
  }

  const assume = Object.hasOwn(spec, "assume") ? spec.assume : [];
  if (!Array.isArray(assume) || assume.length > limits.assumptions)
    throw Error("Expected at most eight assumptions");
  const assumptions = Array.from(assume, (term, i) =>
    parse(term, "predicate", "assume[" + i + "]", 0, false),
  );
  function output(side) {
    const source = record(spec[side], side, ["value", "memory"]);
    const memory = record(
      Object.hasOwn(source, "memory") ? source.memory : {},
      side + ".memory",
    );
    const ports = names(Object.keys(memory), side + ".memory");
    if (ports.length > limits.objects)
      throw Error("Expected at most four memory outputs");
    const value = Object.hasOwn(source, "value")
      ? parse(source.value, "bits", side + ".value")
      : null;
    if (!value && !ports.length)
      throw Error(side + " has no observable outputs");
    const parsed = Object.fromEntries(
      ports.map((port) => [
        port,
        parse(memory[port], "memory", side + ".memory." + port),
      ]),
    );
    return { value, memory: parsed, ports };
  }
  const left = output("left");
  const right = output("right");
  if (
    !!left.value !== !!right.value ||
    left.ports.length !== right.ports.length ||
    left.ports.some(
      (port, i) =>
        port !== right.ports[i] ||
        left.memory[port].length !== right.memory[port].length,
    )
  )
    throw Error(
      "Both sides need the same observable value and memory port shapes",
    );
  if (
    left.ports.reduce((sum, port) => sum + left.memory[port].length, 0) >
    limits.observedCells
  )
    throw Error("Observable memory exceeds 64 finite cells");

  const queries = Object.hasOwn(spec, "aliases") ? spec.aliases : [];
  if (!Array.isArray(queries) || queries.length > limits.aliases)
    throw Error("Expected at most eight alias queries");
  const aliases = Array.from(queries, (query, i) => {
    const path = "aliases[" + i + "]";
    record(query, path, ["left", "right"]);
    return Object.fromEntries(
      ["left", "right"].map((side) => {
        const location = path + "." + side;
        const { object, index } = record(query[side], location, [
          "object",
          "index",
        ]);
        if (typeof object !== "string" || !Object.hasOwn(arrays, object))
          throw Error(location + " needs a declared array object");
        return [
          side,
          {
            object,
            length: arrays[object],
            location,
            index: parse(index, "bits", location + ".index", 0, false),
          },
        ];
      }),
    );
  });

  return {
    width,
    inputs,
    arrays: Object.fromEntries(objects.map((name) => [name, arrays[name]])),
    assume: structuredClone(assume),
    assumptions,
    left,
    right,
    aliases,
  };
}
