import { controlFlow, disassemble } from "./instructions.mjs";
import { liftIntegerMethod } from "./lift.mjs";
import { liftMethod } from "./lift-method.mjs";
import { JVMClassError, Reader } from "./reader.mjs";

export { JVMClassError };

const tagNames = new Map([
  [1, "utf8"], [3, "integer"], [4, "float"], [5, "long"], [6, "double"], [7, "class"],
  [8, "string"], [9, "field"], [10, "method"], [11, "interface-method"],
  [12, "name-and-type"], [15, "method-handle"], [16, "method-type"], [17, "dynamic"],
  [18, "invoke-dynamic"], [19, "module"], [20, "package"],
]);
const fieldConstantTags = new Map([
  ["B", 3], ["C", 3], ["I", 3], ["S", 3], ["Z", 3],
  ["F", 4], ["J", 5], ["D", 6], ["Ljava/lang/String;", 8],
]);
const preview = (value) => value.slice(0, 256);
const address = (n) => "0x" + n.toString(16);
const unresolved = [
  "JVM verifier, stack maps, class initialization, bootstrap methods and dynamic dispatch are unresolved. Pseudocode covers methods without exception handlers and names erased types; it is withheld for a method that uses anything unsupported.",
  "Handler edges are conservative possibilities; static analysis does not determine the exceptions thrown or handler precedence.",
  "JAR containers, module resolution, and class loading are outside this class-file reader.",
];

function entry(pool, index, tags, reader) {
  const value = pool[index];
  if (!value || !tags.includes(value.tag)) reader.fail("contains an invalid constant-pool reference");
  return value;
}

function utf8(pool, index, reader) {
  return entry(pool, index, [1], reader).value;
}

function className(pool, index, reader) {
  return utf8(pool, entry(pool, index, [7], reader).references[0], reader);
}

function constantPool(reader, major) {
  const count = reader.count(8192, "constant pool");
  if (!count) reader.fail("has an empty constant-pool header");
  const pool = [null];
  for (let index = 1; index < count; index++) {
    const fileOffset = reader.position;
    const tag = reader.u8();
    const kind = tagNames.get(tag);
    if (!kind || (tag === 17 && major < 55) || ([15, 16, 18].includes(tag) && major < 51) || ((tag === 19 || tag === 20) && major < 53))
      reader.fail("has an unsupported constant-pool tag for its version");
    const record = { index, fileOffset, tag, kind };
    if (tag === 1) record.value = reader.modifiedUTF8();
    else if (tag === 3) record.value = reader.i32();
    else if (tag === 4) record.bits = reader.read(4).toString("hex");
    else if (tag === 5 || tag === 6) {
      const bytes = reader.read(8);
      if (tag === 5) record.value = bytes.readBigInt64BE().toString();
      else record.bits = bytes.toString("hex");
    } else if (tag === 15) {
      record.referenceKind = reader.u8();
      if (!record.referenceKind || record.referenceKind > 9)
        reader.fail("contains an invalid method-handle reference kind");
      record.references = [reader.u16()];
    } else if (tag === 17 || tag === 18) {
      record.bootstrapMethod = reader.u16();
      record.references = [reader.u16()];
    } else if ([9, 10, 11, 12].includes(tag)) record.references = [reader.u16(), reader.u16()];
    else record.references = [reader.u16()];
    pool.push(record);
    if (tag === 5 || tag === 6) {
      if (++index >= count) reader.fail("has a missing reserved constant-pool entry");
      pool.push(null);
    }
  }
  for (const record of pool) {
    if (!record?.references) continue;
    const [first, second] = record.references;
    if ([7, 8, 16, 19, 20].includes(record.tag)) entry(pool, first, [1], reader);
    if ([9, 10, 11].includes(record.tag)) {
      entry(pool, first, [7], reader);
      entry(pool, second, [12], reader);
    }
    if (record.tag === 12) {
      entry(pool, first, [1], reader);
      entry(pool, second, [1], reader);
    }
    if ([17, 18].includes(record.tag)) entry(pool, first, [12], reader);
    if (record.tag === 15) {
      const kind = record.referenceKind;
      const targetTags = kind <= 4 ? [9] : kind === 9 ? [11] : [6, 7].includes(kind) ? [10, 11] : [10];
      entry(pool, first, targetTags, reader);
    }
  }
  return pool;
}

function descriptorType(text, start, allowVoid, reader) {
  let p = start;
  while (text[p] === "[") p++;
  const depth = p - start;
  if (depth > 255) reader.fail("contains a descriptor with excessive dimensions");
  const type = text[p++];
  if (type === "L") {
    const end = text.indexOf(";", p);
    const name = text.slice(p, end);
    if (end < 0 || !name || /[.\[;]/.test(name) || name.split("/").includes(""))
      reader.fail("contains an invalid object descriptor");
    p = end + 1;
  } else if (!type || (!"BCDFIJSZ".includes(type) && !(allowVoid && !depth && type === "V"))) {
    reader.fail("contains an unsupported or invalid descriptor");
  }
  return { end: p, type: preview(text.slice(start, p)), slots: !depth && (type === "D" || type === "J") ? 2 : 1 };
}

function descriptor(text, method, reader) {
  if (!method) {
    const field = descriptorType(text, 0, false, reader);
    if (field.end !== text.length) reader.fail("contains trailing text in a field descriptor");
    return field.type;
  }
  if (text[0] !== "(") reader.fail("contains an invalid method descriptor");
  const parameters = [];
  let p = 1, argumentSlots = 0;
  while (text[p] !== ")") {
    const parameter = descriptorType(text, p, false, reader);
    p = parameter.end;
    argumentSlots += parameter.slots;
    if (argumentSlots > 255) reader.fail("exceeds the method argument slot limit");
    parameters.push(parameter.type);
  }
  const result = descriptorType(text, p + 1, true, reader);
  if (result.end !== text.length) reader.fail("contains trailing text in a method descriptor");
  return { parameters, returnType: result.type, argumentSlots };
}

function attributes(reader, pool, budget, handle) {
  const names = [];
  for (let left = reader.count(512, "attribute count"); left > 0; --left) {
    if (++budget.attributes > 8192) reader.fail("exceeds the class-wide attribute budget");
    const name = utf8(pool, reader.u16(), reader);
    const body = reader.child(reader.u32());
    names.push(preview(name));
    if (handle(name, body)) body.finish();
  }
  return names;
}

const primitiveTypes = {
  B: "byte", C: "char", D: "double", F: "float", I: "int", J: "long", S: "short", Z: "boolean",
};

function displayFieldType(raw) {
  const base = raw.replace(/^\[+/, "");
  const type = primitiveTypes[base] ?? base.slice(1, -1).replaceAll("/", ".");
  return type + "[]".repeat(raw.length - base.length);
}

function readRecordComponents(body, pool, budget) {
  return body.repeat(body.count(1024, "record component table"), () => {
    const fileOffset = body.position;
    const name = utf8(pool, body.u16(), body);
    const raw = utf8(pool, body.u16(), body);
    if (!name || /[.;\[/]/.test(name)) body.fail("contains an invalid record component name");
    if (name.length > 1024 || raw.length > 1024) body.fail("exceeds the record component text budget");
    descriptor(raw, false, body);
    let genericSignature;
    const names = attributes(body, pool, budget, (attribute, data) => {
      if (attribute !== "Signature") return false;
      if (genericSignature !== undefined) data.fail("contains duplicate component Signature attributes");
      genericSignature = utf8(pool, data.u16(), data);
      if (genericSignature.length > 4096) data.fail("exceeds the record component signature budget");
      return true;
    });
    return { name, type: displayFieldType(raw), descriptor: raw, fileOffset, attributes: names, genericSignature };
  });
}

function readCode(method, body, pool, budget) {
  const maxStack = body.u16(), maxLocals = body.u16(), codeSize = body.u32();
  if (!codeSize || codeSize > 65_535) body.fail("has an invalid bytecode length");
  if (maxLocals < method.signature.argumentSlots + ((method.accessFlags & 8) ? 0 : 1))
    body.fail("has insufficient local slots for method arguments");
  const code = body.child(codeSize);
  const { rows, byOffset } = disassemble(code, pool, maxLocals, budget);
  const handlers = body.repeat(body.count(512, "exception handler table"), () => {
    const start = body.u16(), end = body.u16(), handler = body.u16(), type = body.u16();
    if (start >= end || !byOffset.has(start) || !(end === codeSize || byOffset.has(end)) || !byOffset.has(handler))
      body.fail("contains an invalid bytecode exception range");
    return { start, end, handler, catchType: type ? preview(className(pool, type, body)) : null };
  });
  const sourceLines = [], locals = [];
  const names = attributes(body, pool, budget, (name, data) => {
    if (name === "LocalVariableTable") {
      const count = data.count(8192, "local variable table");
      if (locals.length + count > 8192) data.fail("exceeds the method local variable budget");
      for (let left = count; left > 0; --left) {
        const start = data.u16(), end = start + data.u16();
        const variable = preview(utf8(pool, data.u16(), data));
        const raw = utf8(pool, data.u16(), data);
        const type = descriptorType(raw, 0, false, data);
        const slot = data.u16();
        if (type.end !== raw.length || slot + type.slots > maxLocals || !byOffset.has(start) ||
            !(end === codeSize || byOffset.has(end)))
          data.fail("contains an invalid local variable record");
        locals.push({ start, end, name: variable, descriptor: type.type, slot });
      }
      return true;
    }
    if (name !== "LineNumberTable") return false;
    const count = data.count(8192, "line number table");
    if (sourceLines.length + count > 8192) data.fail("exceeds the method line number budget");
    for (const line of data.repeat(count, () => ({ offset: data.u16(), line: data.u16() }))) {
      if (!byOffset.has(line.offset)) data.fail("contains a line number outside instruction boundaries");
      sourceLines.push(line);
    }
    return true;
  });
  sourceLines.sort((a, b) => a.offset - b.offset || a.line - b.line);
  const lines = new Map();
  for (const source of sourceLines) {
    if (!lines.has(source.offset)) lines.set(source.offset, []);
    if (!lines.get(source.offset).includes(source.line)) lines.get(source.offset).push(source.line);
  }
  let activeLines = [];
  for (const row of rows) {
    activeLines = lines.get(row.offset) ?? activeLines;
    if (activeLines.length) row.sourceLines = activeLines.slice(0, 16);
  }
  const cfg = controlFlow(rows, handlers, budget);
  return { instructions: rows, maxStack, maxLocals, codeSize, cfg, sourceLines,
    exceptions: handlers, locals, codeAttributes: names, codeFileOffset: code.base };
}

// Visible overloads by owner, name and parameter count. The lifter adds casts to
// reference arguments when more than one could apply.
function addOverload(index, owner, name, raw) {
  const parameters = raw.slice(1, raw.indexOf(")"));
  const key = owner + "." + name + "/" + (parameters.match(/\[*(?:[BCDFIJSZ]|L[^;]+;)/g)?.length ?? 0);
  if (!index.has(key)) index.set(key, new Set());
  index.get(key).add(parameters);
}
function overloadIndex(pool) {
  const index = new Map();
  for (const item of pool) {
    if (item?.tag !== 10 && item?.tag !== 11) continue;
    const [owner, pair] = item.references, [name, type] = pool[pair].references;
    if (pool[type].value[0] === "(") addOverload(index, pool[pool[owner].references[0]].value, pool[name].value, pool[type].value);
  }
  return index;
}

export function analyzeJVM(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new JVMClassError("requires a byte buffer", 0);
  if (bytes.byteLength > 2 * 1024 * 1024) throw new JVMClassError("exceeds the 2 MiB input budget", 0);
  const reader = new Reader(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (reader.u32() !== 0xcafebabe) reader.fail("has an invalid magic");
  const minor = reader.u16(), major = reader.u16();
  // Minor versions carried meaning before Java 12 only as compiler revisions.
  if (major < 45 || major > 65 || (major > 55 && minor !== 0))
    reader.fail("has an unsupported class-file version " + major + "." + minor + "; supported range is 45.0–65.0 (Java 1.1–21, non-preview)");
  const version = String(major - 44);
  const pool = constantPool(reader, major);
  const budget = { major, instructions: 0, targets: 0, attributes: 0, edges: 0 };
  const accessFlags = reader.u16();
  const classIndex = reader.u16();
  const name = preview(className(pool, classIndex, reader));
  const identityStrings = new Set([pool[classIndex].references[0]]);
  const superIndex = reader.u16();
  const superClass = superIndex ? preview(className(pool, superIndex, reader)) : null;
  if (!superIndex && name !== "java/lang/Object" && !(accessFlags & 0x8000))
    reader.fail("has a missing superclass");
  const interfaces = reader.repeat(reader.count(1024, "interface table"),
    () => preview(className(pool, reader.u16(), reader)));
  const rawMembers = [];
  function member(isMethod) {
    const fileOffset = reader.position, accessFlags = reader.u16();
    const nameIndex = reader.u16(), descriptorIndex = reader.u16();
    const name = preview(utf8(pool, nameIndex, reader));
    const raw = utf8(pool, descriptorIndex, reader);
    if (isMethod && (accessFlags & 0x0100)) { identityStrings.add(nameIndex); identityStrings.add(descriptorIndex); }
    if (raw.length > 1024) reader.fail("exceeds the member descriptor budget");
    const signature = descriptor(raw, isMethod, reader);
    if (isMethod) rawMembers.push({ name: utf8(pool, nameIndex, reader), rawDescriptor: raw });
    return { name, nameIndex, descriptorIndex, accessFlags, descriptor: preview(raw), signature, fileOffset };
  }
  const fields = reader.repeat(reader.count(1024, "field table"), () => {
    const field = member(false);
    field.attributes = attributes(reader, pool, budget, (name, body) => {
      if (name !== "ConstantValue") return false;
      if (field.constantValue) body.fail("contains duplicate ConstantValue attributes");
      const tag = fieldConstantTags.get(field.signature);
      if (!tag) body.fail("contains a ConstantValue attribute for an incompatible field descriptor");
      const { index, kind, value, bits, references } = entry(pool, body.u16(), [tag], body);
      if (tag === 8) {
        const text = utf8(pool, references[0], body);
        field.constantValue = { index, kind, value: preview(text),
          ...(text.length > 256 ? { truncated: true } : {}) };
      } else {
        field.constantValue = { index, kind, ...(bits === undefined ? { value } : { bits }) };
      }
      return true;
    });
    return field;
  });
  let methodIndex = 0;
  const lifts = [];
  const functions = reader.repeat(reader.count(1024, "method table"), () => {
    const method = { id: "f" + methodIndex++, ...member(true) };
    method.address = address(method.fileOffset);
    let code, declaredExceptions;
    method.attributes = attributes(reader, pool, budget, (name, body) => {
      if (name === "Code") {
        if (code) body.fail("contains duplicate Code attributes");
        code = readCode(method, body, pool, budget);
        return true;
      }
      if (name === "Exceptions") {
        if (declaredExceptions) body.fail("contains duplicate Exceptions attributes");
        declaredExceptions = body.repeat(body.count(512, "declared exception table"),
          () => preview(className(pool, body.u16(), body)));
        return true;
      }
      return false;
    });
    const requiresCode = (method.accessFlags & 0x0500) === 0;
    if (requiresCode !== Boolean(code)) reader.fail("violates Code presence for the method access flags");
    const diagnostics = code?.cfg.status === "partial"
      ? [{ code: "edge-budget", offset: method.fileOffset, message: "The CFG exhausted its edge budget." }]
      : [];
    lifts.push(code);
    return { ...method, ...(code ?? { instructions: [], cfg: { status: "unavailable", nodes: [], edges: [] } }),
      pseudocode: null, declaredExceptions: declaredExceptions ?? [], diagnostics };
  });
  let sourceFile, recordComponents, bootstraps;
  const nested = new Map();
  const classAttributes = attributes(reader, pool, budget, (name, data) => {
    if (name === "InnerClasses") {
      for (let left = data.count(4096, "inner class table"); left > 0; --left) {
        const inner = className(pool, data.u16(), data), outer = data.u16(), simple = data.u16();
        data.u16();
        // Anonymous and local classes have no outer class to name them by.
        if (outer && simple) nested.set(inner, { outer: className(pool, outer, data), name: utf8(pool, simple, data) });
      }
      return true;
    }
    if (name === "BootstrapMethods" && major >= 51) {
      if (bootstraps) data.fail("contains duplicate BootstrapMethods attributes");
      bootstraps = data.repeat(data.count(4096, "bootstrap method table"), () => {
        const method = data.u16();
        entry(pool, method, [15], data);
        return { method, arguments: data.repeat(data.count(256, "bootstrap argument table"), () => {
          const index = data.u16();
          if (!pool[index]) data.fail("contains an invalid bootstrap argument");
          return index;
        }) };
      });
      return true;
    }
    if (name === "Record" && major >= 60) {
      if (recordComponents !== undefined) data.fail("contains duplicate Record attributes");
      recordComponents = readRecordComponents(data, pool, budget);
      return true;
    }
    if (name !== "SourceFile") return false;
    if (sourceFile !== undefined) data.fail("contains duplicate SourceFile attributes");
    sourceFile = preview(utf8(pool, data.u16(), data));
    return true;
  });
  reader.finish();
  const context = { pool, className: className(pool, classIndex, reader), bootstraps: bootstraps ?? [], nested, overloads: overloadIndex(pool) };
  for (const { name, rawDescriptor } of rawMembers) addOverload(context.overloads, context.className, name, rawDescriptor);
  functions.forEach((fn, i) => {
    // The integer lifter keeps its established output. Everything it declines
    // goes to the general lifter, which reports the reason when it declines too.
    const integer = liftIntegerMethod(fn, lifts[i], pool);
    fn.pseudocode = integer.status !== "unavailable" ? integer
      : liftMethod({ ...fn, ...rawMembers[i] }, lifts[i], context);
  });
  const constants = pool.filter(Boolean).map((value) =>
    !identityStrings.has(value.index) && Object.hasOwn(value, "value") && typeof value.value === "string"
      ? { ...value, value: preview(value.value), ...(value.value.length > 256 ? { truncated: true } : {}) } : value);
  return {
    info: { kind: "jvm", status: "partial", version, major, minor, name, classIndex, superClass, sourceFile: sourceFile ?? null,
      accessFlags, interfaces, size: reader.bytes.length, functionCount: functions.length,
      instructionCount: budget.instructions, provenance: "JVM class-file records and bytecode", confidence: "decoded" },
    ...(recordComponents !== undefined && { recordComponents }),
    fields, functions, constants, attributes: classAttributes,
    diagnostics: unresolved.map((message) => ({ code: "unsupported-semantics", message })),
    limitations: [...unresolved],
  };
}
