const bounds = Object.freeze({
  input: 2 * 1024 * 1024,
  depth: 72,
  objects: 50000,
  references: 20000,
  collection: 4096,
  valueBytes: 1024 * 1024,
  integerDigits: 256,
});

export class PythonBytecodeError extends Error {
  constructor(message, offset) {
    super(`Python bytecode at file offset ${offset} ${message}`);
    this.name = "PythonBytecodeError";
    this.offset = offset;
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// CPython encodes Unicode using surrogatepass. Preserve valid lone surrogate
// triples and validate all intervening ordinary UTF-8 with the host decoder.
function pythonUnicode(bytes) {
  let start = 0;
  const parts = [];
  for (let i = 0; i + 2 < bytes.length; i++) {
    const first = bytes[i],
      next = bytes[i + 1],
      last = bytes[i + 2];
    if (first !== 0xed || next < 0xa0 || next >= 0xc0 || (last & 0xc0) !== 0x80)
      continue;
    parts.push(
      utf8.decode(bytes.subarray(start, i)),
      String.fromCharCode(0xd000 | ((next & 63) << 6) | (last & 63)),
    );
    start = i + 3;
    i += 2;
  }
  parts.push(utf8.decode(bytes.subarray(start)));
  return parts.join("");
}

class MarshalReader {
  constructor(input, version) {
    this.input = input;
    this.version = version;
    this.offset = 16;
    this.objects = 0;
    this.references = [];
  }

  fail(message, offset = this.offset) {
    throw new PythonBytecodeError(message, offset);
  }

  take(length) {
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > this.input.length - this.offset
    )
      this.fail("has a truncated or invalid field");
    const result = this.input.subarray(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }

  byte() {
    return this.take(1)[0];
  }

  int() {
    return this.take(4).readInt32LE();
  }

  count(limit, context) {
    const n = this.int();
    if (n < 0 || n > limit) this.fail(`exceeds the ${context} limit`);
    return n;
  }

  record(kind, value, offset) {
    return { kind, value, offset };
  }

  expect(depth, kind) {
    const value = this.object(depth);
    if (value?.kind !== kind)
      this.fail(`expected ${kind} data in the code object`);
    return value;
  }

  names(depth) {
    const tuple = this.expect(depth, "tuple").value;
    if (
      tuple.some((item) => item.kind !== "string" || item.value.length > 4096)
    )
      this.fail("has an invalid name tuple");
    return tuple.map((item) => item.value);
  }

  collection(length, depth) {
    if (length > bounds.collection) this.fail("exceeds the collection budget");
    const result = [];
    for (let i = 0; i < length; i++) result.push(this.object(depth + 1));
    return result;
  }

  longInteger() {
    const size = this.int(),
      count = Math.abs(size);
    if (count > bounds.integerDigits)
      this.fail("exceeds the big integer digit budget");
    let result = 0n;
    for (let i = 0; i < count; i++) {
      const digit = this.take(2).readUInt16LE();
      if (digit > 0x7fff || (i + 1 === count && digit === 0))
        this.fail("has an invalid big integer digit");
      result |= BigInt(digit) << BigInt(i * 15);
    }
    return (size < 0 ? -result : result).toString();
  }

  floating(binary) {
    if (binary) {
      const original = this.take(8);
      return {
        decimal: Object.is(original.readDoubleLE(), -0)
          ? "-0"
          : String(original.readDoubleLE()),
        bits: "0x" + original.readBigUInt64LE().toString(16).padStart(16, "0"),
      };
    }
    const text = this.take(this.byte()).toString("latin1");
    if (
      !/^[+-]?(?:inf(?:inity)?|nan|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?)$/i.test(
        text,
      )
    )
      this.fail("has an invalid textual floating-point field");
    return { decimal: text };
  }

  code(depth, offset) {
    const positionalArguments = this.count(
      bounds.collection,
      "positional argument",
    );
    const positionalOnlyArguments = this.count(
      bounds.collection,
      "positional-only argument",
    );
    const keywordOnlyArguments = this.count(
      bounds.collection,
      "keyword-only argument",
    );
    const is311 = this.version === "3.11";
    const declaredLocals = is311
      ? null
      : this.count(bounds.collection, "local");
    const stackSize = this.count(65535, "stack size");
    const flags = this.int() >>> 0;
    const code = this.expect(depth, "bytes");
    const constants = this.expect(depth, "tuple").value;
    const names = this.names(depth);
    const localSlots = this.names(depth);
    let locals, freeVariables, cellVariables;
    if (is311) {
      const kinds = this.expect(depth, "bytes").value;
      if (
        kinds.length !== localSlots.length ||
        kinds.some((kind) => !(kind & 0xe0))
      )
        this.fail("has invalid locals-plus metadata");
      locals = localSlots.filter((_, index) => kinds[index] & 32);
      cellVariables = localSlots.filter((_, index) => kinds[index] & 64);
      freeVariables = localSlots.filter((_, index) => kinds[index] & 128);
    } else {
      locals = localSlots;
      freeVariables = this.names(depth);
      cellVariables = this.names(depth);
      if (declaredLocals !== locals.length)
        this.fail("has inconsistent local totals");
    }
    const optionalSlots =
      Number(Boolean(flags & 4)) + Number(Boolean(flags & 8));
    if (
      positionalOnlyArguments > positionalArguments ||
      positionalArguments + keywordOnlyArguments + optionalSlots > locals.length
    )
      this.fail("has inconsistent argument and local totals");
    const filename = this.expect(depth, "string").value;
    const name = this.expect(depth, "string").value;
    const qualifiedName = is311 ? this.expect(depth, "string").value : null;
    if ([filename, name, qualifiedName].some((text) => text?.length > 4096))
      this.fail("exceeds the code object name length limit");
    const firstLine = this.count(0x7fffffff, "first line");
    const lineTable = this.expect(depth, "bytes");
    const exceptionTable = is311 ? this.expect(depth, "bytes") : null;
    return {
      kind: "code",
      offset,
      code,
      constants,
      names,
      locals,
      localSlots: is311 ? localSlots : [...cellVariables, ...freeVariables],
      freeVariables,
      cellVariables,
      filename,
      name,
      qualifiedName,
      firstLine,
      lineTable,
      exceptionTable,
      positionalArguments,
      positionalOnlyArguments,
      keywordOnlyArguments,
      declaredLocals,
      stackSize,
      flags,
    };
  }

  object(depth, allowNull = false) {
    if (depth > bounds.depth || ++this.objects > bounds.objects)
      this.fail("exceeds marshal depth or object limits");
    const offset = this.offset;
    const byte = this.byte();
    const tag = String.fromCharCode(byte & 0x7f);
    const flagged = Boolean(byte & 0x80);
    if (tag === "0") {
      if (!allowNull || flagged)
        this.fail("has an unexpected NULL sentinel", offset);
      return null;
    }
    if (tag === "r") {
      if (flagged) this.fail("has an invalid flagged reference", offset);
      const result = this.references[this.int()];
      if (!result)
        this.fail("has a cyclic, forward or invalid marshal reference", offset);
      return result;
    }
    const reference = flagged ? this.references.length : null;
    if (reference !== null) {
      if (reference >= bounds.references)
        this.fail("exceeds the reference budget");
      this.references.push(null);
    }
    const value = this.payload(tag, depth, offset);
    if (reference !== null) this.references[reference] = value;
    return value;
  }

  payload(tag, depth, offset) {
    switch (tag) {
      case "N":
        return this.record("none", null, offset);
      case "F":
        return this.record("boolean", false, offset);
      case "T":
        return this.record("boolean", true, offset);
      case "S":
        return this.record("stop-iteration", null, offset);
      case ".":
        return this.record("ellipsis", null, offset);
      case "i":
        return this.record("integer", String(this.int()), offset);
      case "I":
        return this.record(
          "integer",
          String(this.take(8).readBigInt64LE()),
          offset,
        );
      case "l":
        return this.record("integer", this.longInteger(), offset);
      case "g":
      case "f":
        return this.record("float", this.floating(tag === "g"), offset);
      case "y":
      case "x":
        return this.record(
          "complex",
          {
            real: this.floating(tag === "y"),
            imaginary: this.floating(tag === "y"),
          },
          offset,
        );
      case "s": {
        const bytes = this.take(this.count(bounds.valueBytes, "byte string"));
        return {
          ...this.record("bytes", bytes, offset),
          dataOffset: this.offset - bytes.length,
        };
      }
      case "t":
      case "u":
      case "a":
      case "A":
      case "z":
      case "Z": {
        const length =
          tag === "z" || tag === "Z"
            ? this.byte()
            : this.count(bounds.valueBytes, "text");
        const bytes = this.take(length);
        let value;
        try {
          if ("aAzZ".includes(tag) && bytes.some((byte) => byte & 128))
            throw Error();
          value = pythonUnicode(bytes);
        } catch {
          this.fail("has invalid encoded text", offset);
        }
        return this.record("string", value, offset);
      }
      case ")":
        return this.record(
          "tuple",
          this.collection(this.byte(), depth),
          offset,
        );
      case "(":
      case "[":
      case "<":
      case ">": {
        const kind = {
          "(": "tuple",
          "[": "list",
          "<": "set",
          ">": "frozenset",
        }[tag];
        return this.record(
          kind,
          this.collection(this.count(bounds.collection, "collection"), depth),
          offset,
        );
      }
      case "{": {
        const pairs = [];
        for (;;) {
          const key = this.object(depth + 1, true);
          if (key === null) break;
          if (pairs.length >= bounds.collection)
            this.fail("exceeds the dictionary budget");
          pairs.push([key, this.object(depth + 1)]);
        }
        return this.record("dictionary", pairs, offset);
      }
      case "c":
        return this.code(depth + 1, offset);
      default:
        this.fail(
          `has unsupported marshal tag 0x${tag.charCodeAt(0).toString(16)}`,
          offset,
        );
    }
  }
}

const versions = Object.freeze({ 3425: "3.9", 3495: "3.11" });

export function readPyc(input) {
  if (!(input instanceof Uint8Array))
    throw new TypeError("Expected Python bytecode bytes");
  if (input.length < 17 || input.length > bounds.input)
    throw new PythonBytecodeError(
      "expected a header and a whole payload within 2 MiB",
      0,
    );
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const magic = bytes.readUInt16LE(0);
  const version = versions[magic];
  if (bytes[2] !== 13 || bytes[3] !== 10 || !version)
    throw new PythonBytecodeError(
      "has an unsupported stable CPython magic number",
      0,
    );
  const flags = bytes.readUInt32LE(4);
  if (flags !== 0 && flags !== 1 && flags !== 3)
    throw new PythonBytecodeError(
      "has an unsupported PEP 552 invalidation flag",
      4,
    );
  const header =
    flags === 0
      ? {
          magic,
          flags,
          invalidation: "timestamp",
          timestamp: bytes.readUInt32LE(8),
          sourceSize: bytes.readUInt32LE(12),
        }
      : {
          magic,
          flags,
          invalidation: flags === 3 ? "checked-hash" : "unchecked-hash",
          sourceHash: bytes.subarray(8, 16).toString("hex"),
        };
  const reader = new MarshalReader(bytes, version);
  const root = reader.expect(0, "code");
  if (reader.offset !== bytes.length) reader.fail("has trailing payload bytes");
  return { header, version, root };
}
