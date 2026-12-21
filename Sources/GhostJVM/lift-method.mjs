import {
  LiftFailure, OBJECT, STRING, cast, classType, comparison, convert, createNames, floating, identifier, intConstant,
  isIntegral, isReference, isWide, make, negate, parseDescriptor, precedence as P, render, stringLiteral, truth, unify, wrap,
} from "./lift-expression.mjs";
import { analyzeGraph, print, structure } from "./lift-structure.mjs";

// General method lifter: objects, calls, fields, arrays, every return type,
// loops, switches, short-circuit conditions, string concatenation and lambdas.
// It either describes the whole method or reports one reason and no statements.
// Operands stay in JVM evaluation order: anything on the operand stack that can
// observe or cause an effect is saved to a temporary before a statement runs.

const unavailable = reason => ({ status: "unavailable", reason, lines: [] });
const maxInstructions = 4000, maxBlocks = 800;
const binary = { add: ["+", P.add], sub: ["-", P.add], mul: ["*", P.mul], div: ["/", P.mul], rem: ["%", P.mul],
  shl: ["<<", P.shift], shr: [">>", P.shift], ushr: [">>>", P.shift], and: ["&", P.band], or: ["|", P.bor], xor: ["^", P.bxor] };
const letters = { i: "I", l: "J", f: "F", d: "D", b: "B", c: "C", s: "S" };
const compare = { eq: "==", ne: "!=", lt: "<", ge: ">=", gt: ">", le: "<=" };
const arrayTags = [, , , , "Z", "C", "F", "D", "B", "S", "I", "J"];
// Passing a String where Object is declared could select another overload.
const overloaded = new Set(["append", "print", "println", "valueOf", "insert", "format", "printf", "assertEquals", "submit"]);
const localPattern = /^([ilfda])(load|store)(?:_[0-3w])?$/;
const ends = /^(?:[ilfda]?return|athrow|goto|goto_w|tableswitch|lookupswitch)$/;

function fail(row, message) {
  throw new LiftFailure(message + " at " + row.address + " (" + row.mnemonic + ").");
}

function splitBlocks(rows) {
  const at = new Map(rows.map(row => [row.offset, row.index])), leaders = new Set([0]);
  rows.forEach((row, i) => {
    for (const t of row.targets ?? []) leaders.add(at.get(t.target));
    if ((row.targets || ends.test(row.mnemonic)) && i + 1 < rows.length) leaders.add(i + 1);
  });
  const starts = [...leaders].sort((a, b) => a - b), of = new Map(starts.map((s, i) => [s, i]));
  if (starts.length > maxBlocks) throw new LiftFailure("The method exceeds the pseudocode block budget.");
  return starts.map((start, i) => {
    const end = starts[i + 1] ?? rows.length, last = rows[end - 1];
    const to = (last.targets ?? []).map(t => of.get(at.get(t.target)));
    if (!ends.test(last.mnemonic)) to.push(of.get(end));
    return { start, end, to };
  });
}

// Groups the stores and loads of each slot that can observe the same value, so
// a slot that the compiler reused becomes separate variables.
function findVariables(rows, blocks, graph, parameters) {
  const parent = [], definitions = [], byRow = new Map();
  const find = x => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  const join = (a, b) => { parent[find(a)] = find(b); };
  function define(slot, wide, parameter) {
    definitions.push({ slot, wide, parameter });
    parent.push(parent.length);
    return parent.length - 1;
  }
  // A slot holds "unset" until something writes it, so that a path without a
  // write is noticed even when another path has one.
  const unset = -1, initial = new Map();
  const access = row => {
    const match = localPattern.exec(row.mnemonic);
    if (match) return { slot: row.operands[0], store: match[2] === "store", load: match[2] === "load", wide: "ld".includes(match[1]) };
    return row.mnemonic.startsWith("iinc") ? { slot: row.operands[0], store: true, load: true } : null;
  };
  for (const row of rows) { const a = access(row); if (a) initial.set(a.slot, new Set([unset])); }
  for (const p of parameters) initial.set(p.slot, new Set([define(p.slot, isWide(p.type), p)]));
  for (const row of rows) {
    const a = access(row);
    if (a?.store) byRow.set(row.index, { ...a, definition: define(a.slot, a.wide) });
    else if (a) byRow.set(row.index, a);
  }
  const out = new Map();
  function transfer(b, record) {
    const state = new Map();
    for (const p of graph.predecessors.get(b))
      for (const [slot, defs] of out.get(p) ?? []) state.set(slot, new Set([...(state.get(slot) ?? []), ...defs]));
    if (b === 0) for (const [slot, defs] of initial) state.set(slot, new Set([...(state.get(slot) ?? []), ...defs]));
    for (let i = blocks[b].start; i < blocks[b].end; i++) {
      const a = byRow.get(i);
      if (!a) continue;
      if (a.load) {
        const defs = [...(state.get(a.slot) ?? [])];
        if (record) {
          if (!defs.length || defs.includes(unset)) fail(rows[i], "Expected an initialized local");
          for (const d of defs) join(defs[0], d);
          a.use = defs[0];
          if (a.store) join(a.definition, defs[0]);
        }
      }
      if (a.store) {
        state.set(a.slot, new Set([a.definition]));
        // A write also destroys a two-slot value that overlaps it.
        if (a.wide && state.has(a.slot + 1)) state.set(a.slot + 1, new Set([unset]));
        const below = state.get(a.slot - 1);
        if (below && [...below].some(d => d !== unset && definitions[d].wide)) state.set(a.slot - 1, new Set([...[...below].filter(d => d !== unset && !definitions[d].wide), unset]));
      }
    }
    return state;
  }
  const size = state => { let n = 0; for (const s of state?.values() ?? []) n += s.size; return n; };
  for (let changed = true, rounds = 0; changed;) {
    if (++rounds > 60) throw new LiftFailure("Local variable analysis did not settle.");
    changed = false;
    for (const b of graph.order) {
      const next = transfer(b, false), before = out.get(b);
      if (!before || size(before) !== size(next)) changed = true;
      out.set(b, next);
    }
  }
  for (const b of graph.order) transfer(b, true);

  const variables = new Map();
  let next = 0;
  definitions.forEach((d, i) => {
    const root = find(i);
    if (!variables.has(root)) variables.set(root, { name: null, type: null, widened: false, parameter: null });
    if (d.parameter) variables.get(root).parameter = d.parameter;
  });
  for (const v of variables.values())
    if (v.parameter) { v.name = v.parameter.name; v.type = v.parameter.type; }
    else v.name = "l" + next++;
  return row => {
    const a = byRow.get(row.index);
    return variables.get(find(a.use ?? a.definition));
  };
}

// Moves a declaration down to its first assignment when every use is inside the
// same braces. The first textual use must be that assignment, so no path can
// read an older value. Returns the declarations that stay at the top.
function placeDeclarations(header, lines) {
  const wanted = new Set(header.map(([, name]) => name)), seen = new Map();
  lines.forEach((line, i) => {
    for (const [name] of line.text.matchAll(/\b[lst]\d+(?:_\d+)?\b/g))
      if (wanted.has(name)) seen.has(name) ? seen.get(name).push(i) : seen.set(name, [i]);
  });
  const indent = line => line.text.length - line.text.trimStart().length;
  return header.filter(([type, name]) => {
    const [at, ...rest] = seen.get(name) ?? [];
    if (at === undefined) return false;
    const line = lines[at], depth = indent(line);
    if (!line.text.startsWith(name + " = ", depth) || rest[0] === at) return true;
    const final = rest.at(-1) ?? at;
    for (let i = at + 1; i <= final; i++) if (indent(lines[i]) < depth) return true;
    line.text = " ".repeat(depth) + type + " " + line.text.slice(depth);
    return false;
  }).map(([type, name]) => type + " " + name + ";");
}

export function liftMethod(method, code, context) {
  try {
    if (!code) return unavailable("This method has no bytecode body.");
    if (code.exceptions.length) return unavailable("This method contains an exception handler.");
    if (code.instructions.length > maxInstructions) return unavailable("The method exceeds the pseudocode instruction budget.");
    return lift(method, code, context);
  } catch (error) {
    if (error instanceof LiftFailure) return unavailable(error.message);
    throw error;
  }
}

function lift(method, code, { pool, className, bootstraps, overloads, nested }) {
  const rows = code.instructions, isStatic = Boolean(method.accessFlags & 8);
  const names = createNames(className, pool, nested), thisType = classType(className);
  const signature = parseDescriptor(method.rawDescriptor);
  const text = index => pool[index].value;
  const poolClass = index => text(pool[index].references[0]);
  const member = index => {
    const [owner, pair] = pool[index].references, [name, type] = pool[pair].references;
    return { owner: poolClass(owner), name: text(name), descriptor: text(type), tag: pool[index].tag };
  };

  const parameters = [];
  if (!isStatic) parameters.push({ slot: 0, name: "this", type: thisType });
  let slot = isStatic ? 0 : 1;
  signature.parameters.forEach((type, i) => {
    parameters.push({ slot, name: "arg" + i, type });
    slot += isWide(type) ? 2 : 1;
  });

  const plan = splitBlocks(rows);
  const graph = analyzeGraph(plan.length, b => plan[b].to);
  const variableAt = findVariables(rows, plan, graph, parameters);

  // Variable types depend on stored values, and those can depend on variables
  // through loops. Types only widen, so repeating the pass reaches a fixed point.
  for (let round = 0; round < 12; round++) {
    const result = pass();
    if (result) return result;
  }
  throw new LiftFailure("Local variable types did not settle.");

  function pass() {
    const stored = new Map(), blocks = new Map(), incoming = new Map(), declared = new Map(), joins = new Map();
    let temporaries = 0, unsettled = false;
    for (const b of graph.order) incoming.set(b, new Set());

    function branchTo(from, targets) { for (const t of targets) incoming.get(t)?.add(from); }

    function liftBlock(b, stack) {
      const { start, end, to } = plan[b], lines = [];
      let row, last = rows[end - 1], finish = null;
      const emit = (text, exit = false) => lines.push({ row, text, exit });
      function temporary(value) {
        const name = "t" + temporaries++;
        declared.set(name, { type: value.type, block: b, row });
        lines.push({ row, name, text: name + " = " + value.text + ";" });
        const saved = make(name, value.type);
        saved.widened = value.widened;
        return saved;
      }
      const atomic = v => v.fresh || (v.prec === P.primary && !v.effect && !v.text.includes(" ")) || v.constant !== undefined;
      // Runs before any statement: pending operands were evaluated first.
      function settle(variable) {
        for (let i = 0; i < stack.length; i++)
          if (stack[i].effect || (variable && stack[i].reads.has(variable))) stack[i] = temporary(stack[i]);
      }
      // One pending value may cross an edge, because nothing runs before it is used.
      function settleLower() {
        for (let i = 0; i < stack.length - 1; i++) if (stack[i].effect) stack[i] = temporary(stack[i]);
      }
      function settleTop(count) {
        settle();
        for (let i = Math.max(0, stack.length - count); i < stack.length; i++)
          if (!atomic(stack[i])) stack[i] = temporary(stack[i]);
      }
      function push(value) {
        stack.push(value);
        if (stack.length > code.maxStack) fail(row, "Operand stack exceeds max_stack");
      }
      function popRaw() {
        if (!stack.length) fail(row, "Expected an operand");
        return stack.pop();
      }
      function pop(wanted) {
        const value = popRaw();
        if (value.fresh) fail(row, "Uninitialized object used as a value");
        if (value.compared) fail(row, "Floating-point comparison result used as a value");
        return wanted === undefined ? value : convert(value, wanted, names);
      }
      function popReference(type) {
        const value = pop();
        if (!isReference(value.type)) fail(row, "Expected a reference operand");
        return type ? receiverCast(value, type) : value;
      }
      const receiverCast = (value, type) => value.widened && type !== OBJECT || value.type === "null" ? cast(value, type, names) : value;
      const elementType = array => {
        if (array.type[0] !== "[") fail(row, "Array type is unknown");
        return array.type.slice(1);
      };

      function argumentsFor(target, types) {
        const values = types.map(() => popRaw()).reverse();
        const risky = overloaded.has(target.name) || (overloads.get(target.owner + "." + target.name + "/" + types.length)?.size ?? 0) > 1;
        return values.map((value, i) => {
          if (value.fresh) fail(row, "Uninitialized object used as an argument");
          if (value.compared) fail(row, "Floating-point comparison result used as a value");
          const converted = convert(value, types[i], names);
          if (converted.type === "null" || (risky && isReference(types[i]) && converted.type !== types[i])) return cast(converted, types[i], names);
          return converted;
        });
      }
      const list = values => values.map(v => v.text).join(", ");

      function concatenate(parts) {
        const isText = v => v?.type === STRING && !v.widened;
        if (!isText(parts[0]) && !isText(parts[1])) parts = [make('""', STRING), ...parts];
        if (parts.length === 1) parts = [make('""', STRING), ...parts];
        return make(parts.map((v, i) => wrap(v, i ? P.add + 1 : P.add + (isText(v) ? 0 : 1))).join(" + "), STRING, P.add, parts, true);
      }

      function dynamic(index) {
        const item = pool[index], [nameIndex, typeIndex] = pool[item.references[0]].references;
        const { parameters: types, returnType } = parseDescriptor(text(typeIndex));
        const bootstrap = bootstraps[item.bootstrapMethod];
        if (!bootstrap) fail(row, "Missing bootstrap method");
        const factory = member(pool[bootstrap.method].references[0]);
        const id = factory.owner + "." + factory.name;
        if (id === "java/lang/invoke/StringConcatFactory.makeConcatWithConstants" || id === "java/lang/invoke/StringConcatFactory.makeConcat") {
          const values = argumentsFor({ owner: "", name: "" }, types);
          if (factory.name === "makeConcat") return push(concatenate(values));
          if (pool[bootstrap.arguments[0]]?.tag !== 8) fail(row, "Unsupported string concatenation recipe");
          const recipe = text(pool[bootstrap.arguments[0]].references[0]);
          const parts = [];
          let literal = "", value = 0, constant = 1;
          const flush = () => { if (literal) parts.push(make(stringLiteral(literal), STRING)); literal = ""; };
          for (const c of recipe) {
            if (c === "\u0001") { flush(); parts.push(values[value++]); }
            else if (c === "\u0002") {
              const extra = pool[bootstrap.arguments[constant++]];
              if (extra?.tag !== 8) fail(row, "Unsupported string concatenation constant");
              literal += text(extra.references[0]);
            } else literal += c;
          }
          flush();
          if (value !== values.length || parts.includes(undefined)) fail(row, "Malformed string concatenation recipe");
          return push(concatenate(parts));
        }
        if (id !== "java/lang/invoke/LambdaMetafactory.metafactory") fail(row, "Unsupported bootstrap method " + identifier(factory.name));
        const [erased, handle, actual] = bootstrap.arguments.map(i => pool[i]);
        if (erased?.tag !== 16 || handle?.tag !== 15 || actual?.tag !== 16) fail(row, "Malformed lambda bootstrap arguments");
        const target = member(handle.references[0]), kind = handle.referenceKind;
        const targetType = parseDescriptor(target.descriptor);
        const erasedType = parseDescriptor(text(erased.references[0])), actualType = parseDescriptor(text(actual.references[0]));
        // Captured values are fixed when the lambda is created.
        settleTop(types.length);
        for (let i = stack.length - types.length; i < stack.length; i++)
          if (stack[i].reads?.size) stack[i] = temporary(stack[i]);
        const captured = argumentsFor({ owner: "", name: "" }, types);
        const names_ = actualType.parameters.map((_, i) => "p" + i);
        const formal = actualType.parameters.map((type, i) =>
          type === erasedType.parameters[i] ? make(names_[i], type) : cast(make(names_[i], erasedType.parameters[i]), type, names));
        const all = [...captured, ...formal];
        const receiver = kind === 6 || kind === 8 ? null : all.shift();
        if (kind !== 8 && kind !== 6 && !receiver) fail(row, "Malformed lambda receiver");
        if (all.length !== targetType.parameters.length) fail(row, "Lambda arguments do not match its method");
        const call = kind === 8 ? "new " + names.cls(target.owner) + "(" + list(all) + ")"
          : (receiver ? wrap(receiver, P.primary) : names.cls(target.owner)) + "." + identifier(target.name) + "(" + list(all) + ")";
        if (kind < 5) fail(row, "Unsupported lambda target");
        const head = names_.length === 1 ? names_[0] : "(" + names_.join(", ") + ")";
        // The cast names the functional interface when the lambda has no target type.
        const lambda = make(head + " -> " + call, returnType, P.lambda, captured, true);
        lambda.text = "(" + names.type(returnType) + ") (" + lambda.text + ")";
        lambda.prec = P.unary;
        push(lambda);
      }

      function invoke(op) {
        if (op === "invokedynamic") return dynamic(row.constantIndex);
        const target = member(row.constantIndex), { parameters: types, returnType } = parseDescriptor(target.descriptor);
        const args = argumentsFor(target, types);
        let head, parts = args;
        if (target.name === "<init>") {
          if (op !== "invokespecial") fail(row, "Invalid constructor call");
          const object = popRaw();
          if (object.fresh) {
            if (object.fresh.name !== target.owner) fail(row, "Constructor does not match the new object");
            const created = make("new " + names.cls(target.owner) + "(" + list(args) + ")", classType(target.owner), P.primary, args, true);
            const copies = stack.reduce((n, v) => n + (v.fresh === object.fresh), 0);
            if (copies === 0) { settle(); emit(created.text + ";"); }
            else if (copies === 1 && stack.at(-1).fresh === object.fresh) stack[stack.length - 1] = created;
            else {
              settle();
              const saved = temporary(created);
              stack.forEach((v, i) => { if (v.fresh === object.fresh) stack[i] = saved; });
            }
            return;
          }
          if (object.text !== "this" || method.name !== "<init>") fail(row, "Invalid constructor receiver");
          settle();
          return emit((target.owner === className ? "this" : "super") + "(" + list(args) + ");");
        }
        if (target.name[0] === "<") fail(row, "Invalid method name");
        if (op === "invokestatic") head = names.cls(target.owner);
        else {
          const receiver = popReference(classType(target.owner));
          if (op === "invokespecial" && target.owner !== className) {
            if (receiver.text !== "this") fail(row, "Unsupported superclass call receiver");
            head = target.tag === 11 ? names.cls(target.owner) + ".super" : "super";
          } else head = wrap(receiver, P.primary);
          parts = [receiver, ...args];
        }
        const call = make(head + "." + identifier(target.name) + "(" + list(args) + ")", returnType, P.primary, parts, true);
        if (returnType === "V") { settle(); emit(call.text + ";"); }
        else { call.statement = true; push(call); }
      }

      function condition(op) {
        if (op === "ifnull" || op === "ifnonnull")
          return comparison(op === "ifnull" ? "==" : "!=", popReference(), make("null", "null"));
        const [, pair, name] = /^if(_icmp|_acmp)?(\w\w)$/.exec(op), sign = compare[name];
        if (pair === "_acmp") { const right = popReference(), left = popReference(); return comparison(sign, left, right); }
        if (pair) {
          const right = pop(), left = pop();
          if (!isIntegral(left.type) || !isIntegral(right.type)) fail(row, "Expected integer operands");
          if (/^[!=]=$/.test(sign) && (left.type === "Z" || right.type === "Z")) {
            const bool = left.type === "Z" ? right : left;
            if (bool.type === "Z" || bool.constant === 0 || bool.constant === 1)
              return comparison(sign, convert(left, "Z", names), convert(right, "Z", names));
          }
          return comparison(sign, left.type === "Z" ? convert(left, "I", names) : left, right.type === "Z" ? convert(right, "I", names) : right);
        }
        const value = popRaw();
        if (value.compared) {
          const { left, right, nan } = value.compared;
          if (nan === undefined || name === "eq" || name === "ne") return comparison(sign, left, right, nan !== undefined);
          const jumpsOnNaN = { lt: nan < 0, le: nan < 0, gt: nan > 0, ge: nan > 0 }[name];
          const direct = comparison(sign, left, right, true);
          return jumpsOnNaN ? { kind: "not", inner: { ...direct, op: { lt: ">=", ge: "<", gt: "<=", le: ">" }[name] } } : direct;
        }
        if (!isIntegral(value.type)) fail(row, "Expected an integer operand");
        if (value.type === "Z") {
          if (name === "ne") return truth(value);
          if (name === "eq") return negate(truth(value));
        }
        return comparison(sign, value.type === "Z" ? convert(value, "I", names) : value, intConstant(0));
      }

      function local(match) {
        const kind = match[1], variable = variableAt(row);
        if (match[2] === "load") {
          if (!variable.type) fail(row, "Local variable type is unresolved");
          const matches = kind === "a" ? isReference(variable.type) : kind === "i" ? isIntegral(variable.type) : variable.type === letters[kind];
          if (!matches) fail(row, "Local variable has another type");
          const onlyNull = variable.type === "null";
          const value = make(variable.name, onlyNull ? OBJECT : variable.type);
          value.widened = variable.widened || onlyNull;
          if (variable.name !== "this") value.reads = new Set([variable.name]);
          return push(value);
        }
        const value = pop();
        const matches = kind === "a" ? isReference(value.type) : kind === "i" ? isIntegral(value.type) : value.type === letters[kind];
        if (!matches) fail(row, "Stored value has another type");
        assign(variable, value);
      }
      function assign(variable, value) {
        if (variable.name === "this") fail(row, "Assignment to this");
        if (!stored.has(variable)) stored.set(variable, []);
        stored.get(variable).push(value);
        if (!variable.type) { const first = unify([value]); variable.type = first.type; variable.widened = Boolean(first.widened); unsettled = true; }
        if (variable.parameter && isIntegral(variable.type) && variable.type !== "I" && value.type !== variable.type && value.constant === undefined)
          fail(row, "Stored value may not fit the parameter type");
        settle(variable.name);
        const safe = isIntegral(value.type) && isIntegral(variable.type) && variable.type === "I" && value.type !== "Z" ? value
          : isReference(value.type) && !variable.parameter ? value : unsettled ? value : convert(value, variable.type, names);
        emit(variable.name + " = " + safe.text + ";");
      }

      for (let i = start; i < end; i++) {
        row = rows[i];
        const op = row.mnemonic, [operand] = row.operands;
        let match;
        if (op === "nop") continue;
        if (op === "aconst_null") push(make("null", "null"));
        else if (op === "iconst_m1") push(intConstant(-1));
        else if ((match = /^([ilfd])const_(\d)$/.exec(op)))
          push(match[1] === "i" ? intConstant(Number(match[2])) : make(match[2] + { l: "L", f: ".0f", d: ".0" }[match[1]], letters[match[1]]));
        else if (op === "bipush" || op === "sipush") push(intConstant(operand));
        else if (/^ldc/.test(op)) {
          const item = pool[row.constantIndex];
          if (item.tag === 3) push(intConstant(item.value));
          else if (item.tag === 4) push(floating(item.bits, "F"));
          else if (item.tag === 5) push(make(item.value + "L", "J", item.value[0] === "-" ? P.unary : P.primary));
          else if (item.tag === 6) push(floating(item.bits, "D"));
          else if (item.tag === 8) push(make(stringLiteral(text(item.references[0])), STRING));
          else if (item.tag === 7) push(make(names.type(classType(poolClass(row.constantIndex))) + ".class", "Ljava/lang/Class;", P.primary, [], true));
          else fail(row, "Unsupported constant");
        } else if ((match = localPattern.exec(op))) local(match);
        else if (op === "iinc" || op === "iinc_w") {
          const variable = variableAt(row), change = row.operands[1];
          if (variable.type !== "I") {
            if (!variable.type || variable.parameter || !isIntegral(variable.type)) fail(row, "Expected an integer local");
            variable.type = "I"; unsettled = true;
          }
          if (!stored.has(variable)) stored.set(variable, []);
          stored.get(variable).push(make(variable.name, "I"));
          settle(variable.name);
          emit(variable.name + (Math.abs(change) === 1 ? (change > 0 ? "++" : "--") : (change < 0 ? " -= " + -change : " += " + change)) + ";");
        } else if ((match = /^([ilfd])(add|sub|mul|div|rem|shl|shr|ushr|and|or|xor)$/.exec(op))) {
          const type = letters[match[1]], [sign, prec] = binary[match[2]], shift = /sh/.test(match[2]);
          let right = pop(), left = pop();
          if (type === "I" && /^(and|or|xor)$/.test(match[2]) && (left.type === "Z" || right.type === "Z") &&
              [left, right].every(v => v.type === "Z" || v.constant === 0 || v.constant === 1)) {
            if (match[2] === "xor" && right.constant === 1) { push(render(negate(truth(left)))); continue; }
            left = convert(left, "Z", names); right = convert(right, "Z", names);
            push(make(wrap(left, prec) + " " + sign + " " + wrap(right, prec + 1), "Z", prec, [left, right]));
            continue;
          }
          if (type === "I" || shift) { if (right.type === "Z") right = convert(right, "I", names); if (!isIntegral(right.type)) fail(row, "Expected an integer operand"); }
          else if (right.type !== type) fail(row, "Operand has another type");
          if (type === "I") { if (left.type === "Z") left = convert(left, "I", names); if (!isIntegral(left.type)) fail(row, "Expected an integer operand"); }
          else if (left.type !== type) fail(row, "Operand has another type");
          const throws = "IJ".includes(type) && /div|rem/.test(match[2]);
          push(make(wrap(left, prec) + " " + sign + " " + wrap(right, prec + 1), type, prec, [left, right], throws));
        } else if ((match = /^([ilfd])neg$/.exec(op))) {
          const value = pop(letters[match[1]]);
          push(make("-" + (value.text[0] === "-" ? "(" + value.text + ")" : wrap(value, P.unary)), letters[match[1]], P.unary, [value]));
        } else if ((match = /^([ilfd])2([ilfdbcs])$/.exec(op))) {
          let value = pop();
          const from = letters[match[1]];
          if (from === "I" ? !isIntegral(value.type) : value.type !== from) fail(row, "Conversion operand has another type");
          if (value.type === "Z") value = convert(value, "I", names);
          const type = letters[match[2]];
          push(make("(" + names.type(type) + ") " + wrap(value, P.unary), type, P.unary, [value]));
        } else if (op === "lcmp" || /^[fd]cmp[lg]$/.test(op)) {
          const type = letters[op[0]], right = pop(type), left = pop(type);
          if (op === "lcmp" && !/^if(eq|ne|lt|ge|gt|le)$/.test(rows[i + 1]?.mnemonic)) {
            push(make("Long.compare(" + left.text + ", " + right.text + ")", "I", P.primary, [left, right], true));
          } else {
            const value = make("comparison", "I", P.primary, [left, right]);
            value.compared = { left, right, nan: op === "lcmp" ? undefined : op.endsWith("g") ? 1 : -1 };
            push(value);
          }
        } else if (op === "pop" || op === "pop2") {
          const value = popRaw();
          if (op === "pop2" && !isWide(value.type)) {
            stack.push(value);
            settleTop(2);
            popRaw(); popRaw();
          } else if (value.effect) {
            settle();
            if (value.statement) emit(value.text + ";");
            else { stack.push(value); settle(); stack.pop(); }
          }
        } else if (/^dup/.test(op) || op === "swap") {
          const [, two, skip] = /^dup(2?)(?:_x(\d))?$/.exec(op) ?? [];
          settleTop(4);
          if (op === "swap") { const a = popRaw(), c = popRaw(); push(a); push(c); continue; }
          const top = [popRaw()];
          if (isWide(top[0].type) !== Boolean(two) || (two && !isWide(top[0].type))) {
            if (!two) fail(row, "Cannot duplicate half of a wide value");
            top.unshift(popRaw());
          }
          const under = [];
          for (let width = 0; width < Number(skip ?? 0);) { const v = popRaw(); under.unshift(v); width += isWide(v.type) ? 2 : 1; }
          stack.push(...top, ...under, ...top);
          if (stack.length > code.maxStack) fail(row, "Operand stack exceeds max_stack");
        } else if ((match = /^([ilfdabcs])aload$/.exec(op))) {
          const at = pop("I"), array = popReference(), type = elementType(array);
          checkElement(match[1], type);
          push(make(wrap(array, P.primary) + "[" + at.text + "]", type, P.primary, [array, at], true));
        } else if ((match = /^([ilfdabcs])astore$/.exec(op))) {
          const raw = pop(), at = pop("I"), array = popReference(), type = elementType(array);
          checkElement(match[1], type);
          const value = convert(raw, type, names);
          settle();
          emit(wrap(array, P.primary) + "[" + at.text + "] = " + value.text + ";");
        } else if (/^(get|put)(static|field)$/.test(op)) {
          const field = member(row.constantIndex), isPut = op[0] === "p";
          const value = isPut ? pop(field.descriptor) : null;
          const receiver = op.endsWith("field") ? popReference(classType(field.owner)) : null;
          const simple = !receiver && isPut && method.name === "<clinit>" && field.owner === className;
          const name = (receiver ? wrap(receiver, P.primary) + "." : simple ? "" : names.cls(field.owner) + ".") + identifier(field.name);
          if (isPut) { settle(); emit(name + " = " + value.text + ";"); }
          else push(make(name, field.descriptor, P.primary, receiver ? [receiver] : [], true));
        } else if (op.startsWith("invoke")) invoke(op);
        else if (op === "new") push({ ...make("new", OBJECT), fresh: { name: poolClass(row.constantIndex), row: i } });
        else if (op === "newarray" || op === "anewarray") {
          const size = pop("I");
          const element = op === "newarray" ? arrayTags[operand] : classType(poolClass(row.constantIndex));
          const depth = /^\[*/.exec(element)[0].length;
          push(make("new " + names.type(element.slice(depth)) + "[" + size.text + "]" + "[]".repeat(depth), "[" + element, P.unary, [size], true));
        } else if (op === "multianewarray") {
          const type = poolClass(row.constantIndex), count = row.operands[1], depth = /^\[*/.exec(type)[0].length;
          const sizes = Array.from({ length: count }, () => pop("I")).reverse();
          push(make("new " + names.type(type.slice(depth)) + sizes.map(s => "[" + s.text + "]").join("") + "[]".repeat(depth - count), type, P.unary, sizes, true));
        } else if (op === "arraylength") {
          const array = popReference();
          elementType(array);
          push(make(wrap(array, P.primary) + ".length", "I", P.primary, [array], true));
        } else if (op === "checkcast") push(cast(popReference(), classType(poolClass(row.constantIndex)), names));
        else if (op === "instanceof") {
          const value = popReference();
          push(make(wrap(value, P.rel) + " instanceof " + names.type(classType(poolClass(row.constantIndex))), "Z", P.rel, [value]));
        } else if (/^[ilfda]?return$/.test(op)) {
          const type = signature.returnType;
          if (op === "return") {
            if (type !== "V") fail(row, "Return does not match the method descriptor");
            settle();
            emit("return;", true);
          } else {
            const kind = op[0];
            if (type === "V" || (kind === "a" ? !isReference(type) : kind === "i" ? !isIntegral(type) : type !== letters[kind]))
              fail(row, "Return does not match the method descriptor");
            const value = pop(type);
            settle();
            emit("return " + value.text + ";", true);
          }
          finish = { kind: "exit" };
        } else if (op === "athrow") {
          const operand = pop(), value = operand.type === "null" ? operand : receiverCast(operand, "Ljava/lang/Throwable;");
          if (!isReference(value.type)) fail(row, "Expected a reference operand");
          settle();
          emit("throw " + value.text + ";", true);
          finish = { kind: "exit" };
        } else if (op === "goto" || op === "goto_w") finish = { kind: "goto", to: to[0] };
        else if (op.startsWith("if")) {
          const test = condition(op);
          settle();
          finish = to[0] === to[1] ? null : { kind: "if", condition: test, yes: to[0], no: to[1] };
          if (!finish) {
            const value = render(test);
            if (value.effect) temporary(value);
            finish = { kind: "goto", to: to[0] };
          }
        } else if (op === "tableswitch" || op === "lookupswitch") {
          const value = pop("I"), cases = new Map();
          settle();
          row.targets.forEach((t, n) => {
            if (!cases.has(to[n])) cases.set(to[n], []);
            cases.get(to[n]).push(t.match);
          });
          const entries = [...cases].map(([target, matches]) => ({ to: target,
            matches: matches.sort((a, c) => (a === null) - (c === null) || a - c) }));
          entries.sort((a, c) => a.matches.includes(null) - c.matches.includes(null));
          finish = { kind: "switch", value, cases: entries };
        } else fail(row, "Unsupported instruction");
      }
      function checkElement(kind, type) {
        const matches = kind === "a" ? isReference(type) : kind === "b" ? type === "B" || type === "Z" : type === letters[kind];
        if (!matches) fail(row, "Array element has another type");
      }
      finish ??= { kind: "goto", to: to[0] };
      if (finish.kind === "goto") settleLower();
      for (const v of stack) if (v.compared) fail(last, "A comparison crosses a branch");
      return { lines, last, end: finish, stack };
    }

    const successors = end => end.kind === "goto" ? [end.to] : end.kind === "if" ? [end.yes, end.no]
      : end.kind === "switch" ? end.cases.map(c => c.to) : [];
    function detach(b) {
      for (const t of successors(blocks.get(b).end)) incoming.get(t).delete(b);
      blocks.delete(b);
    }
    const sameValue = (a, b) => a === b || (a.fresh ? a.fresh === b.fresh : !b.fresh && a.text === b.text && a.type === b.type);

    // if (a) x else y with one pending value becomes a ?: b.
    function selectValues(b) {
      for (let changed = true; changed;) {
        changed = false;
        for (const p of incoming.get(b)) {
          const arm = blocks.get(p);
          if (!arm || graph.loops.has(p) || arm.lines.length || arm.end.kind !== "goto" || incoming.get(p).size !== 1) continue;
          const [head] = incoming.get(p), top = blocks.get(head);
          if (top?.end.kind !== "if") continue;
          const other = top.end.yes === p ? top.end.no : top.end.yes, peer = blocks.get(other);
          if (other === p || !incoming.get(b).has(other) || !peer || graph.loops.has(other) || peer.lines.length || peer.end.kind !== "goto" || incoming.get(other).size !== 1) continue;
          const yes = blocks.get(top.end.yes).stack, no = blocks.get(top.end.no).stack, n = top.stack.length;
          if (yes.length !== n + 1 || no.length !== n + 1 || !top.stack.every((v, i) => sameValue(v, yes[i]) && sameValue(v, no[i]))) continue;
          const a = yes[n], c = no[n];
          if (a.fresh || c.fresh) continue;
          const condition = render(top.end.condition);
          let value;
          if (a.constant === 1 && c.constant === 0) value = render(top.end.condition);
          else if (a.constant === 0 && c.constant === 1) value = render(negate(top.end.condition));
          else {
            const { type, widened } = unify([a, c]);
            const arms = [a, c].map(v => isIntegral(type) ? convert(v, type, names) : v);
            value = make(wrap(condition, P.or) + " ? " + wrap(arms[0], P.ternary + 1) + " : " + wrap(arms[1], P.ternary), type, P.ternary, [condition, ...arms]);
            value.widened = widened;
          }
          detach(p); detach(other);
          top.stack = [...top.stack, value];
          top.end = { kind: "goto", to: b };
          incoming.get(b).add(head);
          changed = true;
          break;
        }
      }
    }
    // Joins a side-effect-free block that only tests a condition into its predecessor.
    // A loop header stays separate: later blocks still branch back to it.
    function joinConditions(b) {
      const block = blocks.get(b);
      if (graph.loops.has(b) || block.lines.length || block.end.kind !== "if" || incoming.get(b).size !== 1) return;
      const [p] = incoming.get(b), before = blocks.get(p);
      if (p === b || before?.end.kind !== "if" || before.end.yes === before.end.no) return;
      if (block.stack.length !== before.stack.length || !block.stack.every((v, i) => sameValue(v, before.stack[i]))) return;
      const outer = before.end, inner = block.end;
      const onYes = outer.yes === b, shared = onYes ? outer.no : outer.yes;
      if (shared !== inner.yes && shared !== inner.no) return;
      const test = onYes ? outer.condition : negate(outer.condition);
      // test && inner leads to its other target; everything else goes to shared.
      const sharedIsNo = inner.no === shared;
      const joined = { kind: "and", left: test, right: sharedIsNo ? inner.condition : negate(inner.condition) };
      const target = sharedIsNo ? inner.yes : inner.no;
      detach(b);
      before.end = { kind: "if", condition: joined, yes: target, no: shared };
      branchTo(p, [target, shared]);
      joinConditions(p);
    }

    // Appends a block to its only predecessor when that one always continues here.
    function joinSequence(b) {
      if (graph.loops.has(b) || incoming.get(b).size !== 1) return b;
      const [p] = incoming.get(b), before = blocks.get(p), block = blocks.get(b);
      if (before.end.kind !== "goto") return b;
      const next = successors(block.end);
      detach(b);
      before.lines.push(...block.lines);
      Object.assign(before, { end: block.end, last: block.last, stack: block.stack });
      branchTo(p, next);
      return p;
    }

    function entryStack(b) {
      if (b === graph.order[0]) return [];
      const forward = [...incoming.get(b)].filter(p => blocks.has(p));
      const stacks = forward.map(p => blocks.get(p).stack);
      if (!stacks.length) throw new LiftFailure("Unreachable block in the method graph");
      const height = stacks[0].length;
      if (stacks.some(s => s.length !== height)) fail(rows[plan[b].start], "Different operand stack heights at a join");
      if (graph.loops.has(b) && height) fail(rows[plan[b].start], "Operands stay on the stack across a loop");
      if (stacks.length === 1) return stacks[0].slice();
      const assigned = [];
      const result = stacks[0].map((first, i) => {
        const values = stacks.map(s => s[i]);
        if (values.every(v => sameValue(v, first))) return first;
        if (values.some(v => v.fresh)) fail(rows[plan[b].start], "Different new objects meet at a join");
        const { type, widened } = unify(values), name = "s" + b + (height > 1 ? "_" + i : "");
        declared.set(name, { type, block: null, row: rows[plan[b].start] });
        assigned.push({ name, type, position: i });
        const value = make(name, type);
        value.widened = widened;
        return value;
      });
      if (assigned.length) joins.set(b, assigned);
      return result;
    }

    for (const b of graph.order) {
      if (b !== graph.order[0] && !incoming.get(b).size) continue;
      selectValues(b);
      const block = liftBlock(b, entryStack(b));
      blocks.set(b, block);
      branchTo(b, successors(block.end));
      joinConditions(joinSequence(b));
    }

    for (const [variable, values] of stored) {
      if (variable.parameter) continue;
      // Loads of the variable itself add no information about its type.
      const { type, widened } = unify(values.filter(v => v.text !== variable.name || v.type !== variable.type).length
        ? values.filter(v => v.text !== variable.name || v.type !== variable.type) : values);
      const rank = t => t === "null" ? 0 : t === OBJECT || t === "I" ? 2 : 1;
      if (type !== variable.type || Boolean(widened) !== variable.widened) {
        if (rank(type) < rank(variable.type) && variable.settledOnce) continue;
        variable.type = type; variable.widened = Boolean(widened); variable.settledOnce = true; unsettled = true;
      }
    }
    if (unsettled) return null;

    function edgeLines(from, to) {
      const source = blocks.get(from);
      return (joins.get(to) ?? []).map(({ name, type, position }) =>
        ({ row: source.last, text: name + " = " + convert(source.stack[position], type, names).text + ";" }));
    }
    // Declare a temporary where it is assigned unless another block reads it.
    const mentions = new Map();
    const note = (b, text) => { for (const [name] of text.matchAll(/\bt\d+\b/g)) {
      if (!mentions.has(name)) mentions.set(name, new Set());
      mentions.get(name).add(b);
    } };
    for (const [b, block] of blocks) {
      for (const line of block.lines) note(b, line.text);
      if (block.end.kind === "if") note(b, render(block.end.condition).text);
      if (block.end.kind === "switch") note(b, block.end.value.text);
      for (const t of successors(block.end)) for (const line of edgeLines(b, t)) note(b, line.text);
    }
    const header = [];
    for (const variable of stored.keys())
      if (!variable.parameter) header.push([names.type(variable.type), variable.name]);
    for (const [name, item] of declared) {
      if (item.block !== null && (mentions.get(name)?.size ?? 0) <= 1) continue;
      item.block = null;
      header.push([names.type(item.type), name]);
    }
    for (const block of blocks.values())
      for (const line of block.lines)
        if (line.name && declared.get(line.name).block !== null) line.text = names.type(declared.get(line.name).type) + " " + line.text;

    const lines = print(structure(graph.order[0], blocks, edgeLines)), first = rows[0];
    const declarations = placeDeclarations(header, lines).map(text =>
      ({ offset: first.offset, address: first.address, fileOffset: first.fileOffset, operation: first.mnemonic, text }));
    return { status: graph.order.length === 1 ? "straight-line" : "structured", lines: [...declarations, ...lines] };
  }
}
