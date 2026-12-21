// Java expression model for the general method lifter. An expression is a value
// { text, type, prec, effect, reads } where type is a JVM descriptor (or "null"),
// effect means evaluation can throw, call code or observe the heap, and reads
// names the mutable locals it depends on. The lifter uses effect and reads to
// decide when a pending operand has to be saved before a statement runs.
export class LiftFailure extends Error {}

export const OBJECT = "Ljava/lang/Object;", STRING = "Ljava/lang/String;";
const primitives = { B: "byte", C: "char", D: "double", F: "float", I: "int", J: "long", S: "short", Z: "boolean", V: "void" };
const keywords = new Set(("abstract assert boolean break byte case catch char class const continue default do double else " +
  "enum extends final finally float for goto if implements import instanceof int interface long native new package private " +
  "protected public return short static strictfp super switch synchronized this throw throws transient try void volatile " +
  "while true false null _").split(" "));
const none = new Set();
export const precedence = { lambda: 1, ternary: 2, or: 3, and: 4, bor: 5, bxor: 6, band: 7, eq: 8, rel: 9, shift: 10, add: 11, mul: 12, unary: 13, primary: 15 };

const hex4 = unit => "\\u" + unit.toString(16).padStart(4, "0");
// Class files allow names that Java source does not. Escaping keeps control
// characters and punctuation from being mistaken for code.
export function identifier(name) {
  if (keywords.has(name)) return name + "\\u200b";
  const text = [...name].map((c, i) => (i ? /[\p{ID_Continue}$]/u : /[\p{ID_Start}$_]/u).test(c) && !/[\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(c)
    ? c : Array.from({ length: c.length }, (_, k) => hex4(c.charCodeAt(k))).join("")).join("");
  return text || "\\u0000";
}

export const isReference = type => type === "null" || type[0] === "L" || type[0] === "[";
export const isIntegral = type => "IZBCS".includes(type) && type.length === 1;
export const isWide = type => type === "J" || type === "D";

// Short names for java.lang and the current package, unless that is ambiguous.
export function createNames(className, pool, nested = new Map()) {
  const pkg = className.slice(0, className.lastIndexOf("/") + 1);
  const local = new Set();
  for (const item of pool) {
    if (item?.tag !== 7) continue;
    const name = pool[item.references[0]].value;
    if (name.startsWith(pkg) && !name.slice(pkg.length).includes("/")) local.add(name.slice(pkg.length));
  }
  function cls(name, depth = 0) {
    const inner = nested.get(name);
    if (inner && depth < 16) return cls(inner.outer, depth + 1) + "." + identifier(inner.name);
    const lang = "java/lang/";
    const simple = name.startsWith(lang) ? name.slice(lang.length) : null;
    if (simple && !simple.includes("/") && (pkg === lang || !local.has(simple))) return identifier(simple);
    if (name.startsWith(pkg) && !name.slice(pkg.length).includes("/") && !/^(String|Object|Class|Integer|Long|System|Math)$/.test(name.slice(pkg.length)))
      return identifier(name.slice(pkg.length));
    return name.split("/").map(identifier).join(".");
  }
  function type(descriptor) {
    if (descriptor === "null") return cls("java/lang/Object");
    const depth = /^\[*/.exec(descriptor)[0].length, base = descriptor.slice(depth);
    return (primitives[base] ?? cls(base.slice(1, -1))) + "[]".repeat(depth);
  }
  return { cls, type, className };
}

// Class constants hold either an internal class name or an array descriptor.
export const classType = name => name[0] === "[" ? name : "L" + name + ";";

export function parseDescriptor(raw) {
  const parameters = [];
  const pattern = /\[*(?:[BCDFIJSZ]|L[^;]+;)/y;
  pattern.lastIndex = 1;
  while (raw[pattern.lastIndex] !== ")") {
    const at = pattern.lastIndex, match = pattern.exec(raw);
    if (!match) throw new LiftFailure("Invalid descriptor at " + at);
    parameters.push(match[0]);
    if (parameters.length > 255) throw new LiftFailure("Too many parameters");
  }
  return { parameters, returnType: raw.slice(pattern.lastIndex + 1) };
}

export function make(text, type, prec = precedence.primary, parts = [], effect = false) {
  if (text.length > 8000) throw new LiftFailure("An expression exceeds the text budget");
  let reads = none;
  for (const part of parts) {
    effect ||= part.effect;
    if (part.reads.size) reads = reads.size ? new Set([...reads, ...part.reads]) : part.reads;
  }
  return { text, type, prec, effect, reads };
}
export const wrap = (value, minimum) => value.prec < minimum ? "(" + value.text + ")" : value.text;

export function stringLiteral(text) {
  if (text.length > 4096) throw new LiftFailure("A string constant exceeds the text budget");
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const c = text[i], unit = text.charCodeAt(i);
    const known = { '"': '\\"', "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t" }[c];
    // Java expands \uXXXX before tokenizing, so low controls need octal escapes.
    if (known) out += known;
    else if (unit < 32) out += "\\" + unit.toString(8).padStart(3, "0");
    else if (unit < 127) out += c;
    else out += hex4(unit);
  }
  return out + '"';
}

export function intConstant(value) {
  const item = make(String(value), "I", value < 0 ? precedence.unary : precedence.primary);
  item.constant = value;
  return item;
}

export function floating(bits, type) {
  const buffer = Buffer.from(bits, "hex"), single = type === "F";
  const value = single ? buffer.readFloatBE() : buffer.readDoubleBE();
  if (Number.isNaN(value)) {
    const canonical = bits === (single ? "7fc00000" : "7ff8000000000000");
    return make(canonical ? (single ? "Float" : "Double") + ".NaN"
      : (single ? "Float.intBitsToFloat(0x" + bits + ")" : "Double.longBitsToDouble(0x" + bits + "L)"), type);
  }
  if (!Number.isFinite(value))
    return make((single ? "Float" : "Double") + (value > 0 ? ".POSITIVE_INFINITY" : ".NEGATIVE_INFINITY"), type);
  let text = Object.is(value, -0) ? "-0" : String(value);
  if (single && !Object.is(value, -0))
    for (let digits = 1; digits <= 9; digits++) {
      const candidate = Number(value.toPrecision(digits));
      if (Math.fround(candidate) === value) { text = String(candidate); break; }
    }
  if (!/[.e]/.test(text)) text += ".0";
  return make(text + (single ? "f" : ""), type, text[0] === "-" ? precedence.unary : precedence.primary);
}

// Conditions stay symbolic so that they can be negated and joined exactly.
export function comparison(op, left, right, floatingPoint = false) {
  return { kind: "compare", op, left, right, floatingPoint };
}
export const truth = value => value.condition ?? { kind: "value", value };
const inverse = { "==": "!=", "!=": "==", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };
export function negate(condition) {
  switch (condition.kind) {
    case "not": return condition.inner;
    case "and": return { kind: "or", left: negate(condition.left), right: negate(condition.right) };
    case "or": return { kind: "and", left: negate(condition.left), right: negate(condition.right) };
    // With NaN, !(a < b) differs from a >= b. Equality has no such problem.
    case "compare": if (!condition.floatingPoint || /[!=]=/.test(condition.op) && !/[<>]/.test(condition.op))
      return { ...condition, op: inverse[condition.op] };
  }
  return { kind: "not", inner: condition };
}
export function render(condition) {
  let result;
  if (condition.kind === "value") return condition.value;
  if (condition.kind === "not") {
    const inner = render(condition.inner);
    result = make("!" + wrap(inner, precedence.unary), "Z", precedence.unary, [inner]);
  } else if (condition.kind === "compare") {
    const { left, right, op } = condition, prec = /^[!=]=$/.test(op) ? precedence.eq : precedence.rel;
    result = make(wrap(left, prec) + " " + op + " " + wrap(right, prec + 1), "Z", prec, [left, right]);
  } else {
    const left = render(condition.left), right = render(condition.right), prec = precedence[condition.kind];
    result = make(wrap(left, prec) + (condition.kind === "and" ? " && " : " || ") + wrap(right, prec), "Z", prec, [left, right]);
  }
  result.condition = condition;
  return result;
}

export function cast(value, type, names) {
  return make("(" + names.type(type) + ") " + wrap(value, precedence.unary), type, precedence.unary, [value], value.effect || isReference(type));
}

// Converts a JVM int, boolean or merged reference to the type its use requires.
export function convert(value, wanted, names) {
  const { type } = value;
  if (type === wanted) return value;
  if (isIntegral(wanted) && isIntegral(type)) {
    if (wanted === "Z") {
      if (value.constant === 0 || value.constant === 1) return make(value.constant ? "true" : "false", "Z");
      return render(comparison("!=", convert(value, "I", names), intConstant(0)));
    }
    if (type === "Z") return make(wrap(value, precedence.ternary + 1) + " ? 1 : 0", "I", precedence.ternary, [value]);
    if (value.constant !== undefined) {
      const c = value.constant;
      if (wanted === "C" && c >= 32 && c < 127) return make(c === 39 || c === 92 ? "'\\" + String.fromCharCode(c) + "'" : "'" + String.fromCharCode(c) + "'", "C");
      return make("(" + primitives[wanted] + ") " + c, wanted, precedence.unary);
    }
    return cast(value, wanted, names);
  }
  if (isReference(wanted) && isReference(type)) return value.widened && wanted !== OBJECT ? cast(value, wanted, names) : value;
  throw new LiftFailure("Incompatible operand types");
}

// Smallest type that represents every incoming value without changing it.
export function unify(values) {
  const types = new Set(values.filter(v => v.constant === undefined && v.type !== "null").map(v => v.type));
  if (values.every(v => isReference(v.type))) {
    if (!types.size) return { type: values.some(v => v.type !== "null") ? OBJECT : "null" };
    if (types.size === 1) return { type: [...types][0], widened: values.some(v => v.widened) };
    return { type: OBJECT, widened: true };
  }
  if (values.every(v => isIntegral(v.type))) {
    if (types.size === 1) {
      const [only] = types, fits = { Z: [0, 1], C: [0, 65535], B: [-128, 127], S: [-32768, 32767] }[only];
      if (fits && values.every(v => v.constant === undefined || (v.constant >= fits[0] && v.constant <= fits[1]))) return { type: only };
    }
    return { type: "I" };
  }
  if (types.size === 1 && values.every(v => v.type === values[0].type)) return { type: values[0].type };
  throw new LiftFailure("Values with different JVM types meet at a join");
}
