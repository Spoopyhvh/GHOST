// Only the dumper's serialized layout is interpreted. No VM is linked or launched.
const maxItems = 32_768;
const maxString = 16_384;
const maxStringBytes = 512 * 1024;
export const maxChunkSize = 2 * 1024 * 1024;
const marker = Buffer.from([0x19, 0x93, 13, 10, 0x1a, 10]);

export class Reader {
  constructor(
    bytes,
    { offset = 0, limit = bytes.length, le = true, quota } = {},
  ) {
    this.bytes = bytes;
    this.offset = offset;
    this.limit = limit;
    this.le = le;
    this.quota = quota ?? { items: maxItems, strings: maxStringBytes };
  }
  check(condition, reason) {
    if (!condition)
      throw new Error(
        "Lua bytecode at file offset 0x" +
          this.offset.toString(16) +
          ": " +
          reason,
      );
  }
  take(size) {
    this.check(
      Number.isSafeInteger(size) &&
        size >= 0 &&
        size <= this.limit - this.offset,
      "truncated chunk",
    );
    const start = this.offset;
    this.offset += size;
    return this.bytes.subarray(start, this.offset);
  }
  byte() {
    return this.take(1)[0];
  }
  uint(size) {
    const value = this.take(size);
    if (size === 8)
      return this.le ? value.readBigUInt64LE() : value.readBigUInt64BE();
    return BigInt(
      this.le ? value.readUIntLE(0, size) : value.readUIntBE(0, size),
    );
  }
  float(size) {
    const data = this.take(size);
    return floatValue(
      size === 4
        ? this.le
          ? data.readFloatLE()
          : data.readFloatBE()
        : this.le
          ? data.readDoubleLE()
          : data.readDoubleBE(),
    );
  }
  array(len, read) {
    this.check(
      Number.isSafeInteger(len) && len >= 0 && len <= this.quota.items,
      "aggregate item limit exceeded",
    );
    this.quota.items -= len;
    return Array.from({ length: len }, (_, index) => read(index));
  }
  lua54Size() {
    let value = 0;
    for (let i = 0; i < 8; i++) {
      const byte = this.byte();
      value = value * 128 + (byte & 127);
      this.check(Number.isSafeInteger(value), "size overflow");
      if (byte >= 128) return value;
    }
    this.check(false, "invalid variable-length size");
  }
  uleb(max = 0xffffffff) {
    let value = 0;
    let place = 1;
    for (let i = 0; i < 5; i++) {
      const byte = this.byte();
      value += (byte & 127) * place;
      this.check(value <= max, "ULEB128 overflow");
      if (byte < 128) return value;
      place *= 128;
    }
    this.check(false, "invalid ULEB128");
  }
  text(size, terminated = false) {
    this.check(
      size >= +terminated && size <= maxString && size <= this.quota.strings,
      "string budget exceeded",
    );
    this.quota.strings -= size;
    let data = this.take(size);
    if (terminated) {
      this.check(data.at(-1) === 0, "invalid string terminator");
      data = data.subarray(0, -1);
    }
    return { value: data.toString("utf8"), bytesHex: data.toString("hex") };
  }
  cstring() {
    const end = this.bytes.indexOf(0, this.offset);
    this.check(end >= 0 && end < this.limit, "unterminated debug string");
    return this.text(end - this.offset + 1, true).value;
  }
}

export function floatValue(value) {
  if (Number.isNaN(value)) return "nan";
  if (value === Infinity) return "+inf";
  if (value === -Infinity) return "-inf";
  if (Object.is(value, -0)) return "-0";
  return value;
}

export function readStock(reader, version) {
  const modern = version === "5.4";
  const old = version === "5.1" || version === "5.2";
  const format = reader.byte();
  reader.check(format === 0, "unsupported nonstandard chunk format");
  let intSize,
    sizeSize,
    numSize,
    integrals = false,
    integerSize,
    insSize;
  if (old) {
    const endian = reader.byte();
    reader.check(endian === 0 || endian === 1, "invalid byte order");
    reader.le = endian === 1;
    intSize = reader.byte();
    sizeSize = reader.byte();
    insSize = reader.byte();
    numSize = reader.byte();
    const integralFlag = reader.byte();
    reader.check(integralFlag <= 1, "invalid integral number flag");
    integrals = integralFlag === 1;
    if (version === "5.2")
      reader.check(reader.take(6).equals(marker), "wrong fixed header bytes");
  } else {
    reader.check(reader.take(6).equals(marker), "wrong fixed header bytes");
    if (!modern) {
      intSize = reader.byte();
      sizeSize = reader.byte();
    }
    insSize = reader.byte();
    integerSize = reader.byte();
    numSize = reader.byte();
    reader.check(
      [4, 8].includes(integerSize) && [4, 8].includes(numSize),
      "unsupported numeric layout",
    );
    const integerProbe = reader.take(integerSize);
    const integer = (le) =>
      le
        ? integerProbe.readIntLE(0, 4)
        : integerProbe.readIntBE(integerSize - 4, 4);
    reader.le = integer(true) === 0x5678;
    // Check the full signed sentinel after selecting the byte order.
    const probe = new Reader(integerProbe, { le: reader.le });
    reader.check(
      probe.uint(integerSize) === 0x5678n && reader.float(numSize) === 370.5,
      "unsupported endian or floating-point encoding",
    );
  }
  reader.check(
    insSize === 4 && [4, 8].includes(numSize),
    "unsupported instruction or number width",
  );
  if (!modern)
    reader.check(
      [4, 8].includes(intSize) && [4, 8].includes(sizeSize),
      "unsupported int or size_t width",
    );
  const rootUpvalues = old ? null : reader.byte();
  const functions = [];
  const int = () => {
    if (modern) return reader.lua54Size();
    const value = reader.uint(intSize);
    reader.check(value <= 0x7fffffffn, "invalid integer or item count");
    return Number(value);
  };
  const readString = () => {
    let size;
    if (modern) size = reader.lua54Size();
    else if (old) {
      const largeSize = reader.uint(sizeSize);
      reader.check(largeSize <= BigInt(maxString), "string size exceeds limit");
      size = Number(largeSize);
    } else {
      size = reader.byte();
      if (size === 255) {
        const largeSize = reader.uint(sizeSize);
        reader.check(
          largeSize <= BigInt(maxString),
          "string size exceeds limit",
        );
        size = Number(largeSize);
      }
    }
    return size === 0 ? null : reader.text(size - Number(!old), old);
  };
  const readConstant = (index) => {
    const offset = reader.offset;
    const tag = reader.byte();
    const entry = { id: "k" + index, index, offset };
    if (tag === 0) return { ...entry, type: "nil", value: null };
    if (tag === 1 || (modern && tag === 17)) {
      const value = modern ? tag === 17 : reader.byte() !== 0;
      return { ...entry, type: "boolean", value };
    }
    if (tag === 3 || (!old && tag === 19)) {
      const integral = old ? integrals : modern ? tag === 3 : tag === 19;
      const width = old ? numSize : integerSize;
      const value = integral
        ? BigInt.asIntN(width * 8, reader.uint(width)).toString()
        : reader.float(numSize);
      return { ...entry, type: integral ? "integer" : "number", value };
    }
    if (tag === 4 || (!old && tag === 20)) {
      const data = readString();
      reader.check(data !== null, "null string constant");
      return { ...entry, type: "string", ...data };
    }
    reader.check(false, "unknown constant tag " + tag);
  };
  function readFunction(parent, depth) {
    reader.check(
      depth < 64 && functions.length < 512,
      "prototype budget exceeded",
    );
    const offset = reader.offset;
    const id = "f" + functions.length;
    const fn = {
      id,
      name: parent ? "prototype " + id : "<chunk>",
      parent: parent?.id ?? null,
    };
    functions.push(fn);
    let source =
      version === "5.2"
        ? null
        : (readString()?.value ?? parent?.source ?? null);
    fn.source = source;
    const startLine = int();
    const endLine = int();
    const nups = version === "5.1" ? reader.byte() : null;
    fn.parameters = reader.byte();
    const varargFlags = reader.byte();
    reader.check(version === "5.1" ? (varargFlags & ~7) === 0 : varargFlags <= 1,
      "invalid variadic frame flags");
    fn.variadic = varargFlags !== 0;
    fn.maxStack = reader.byte();
    reader.check(fn.maxStack >= fn.parameters, "invalid prototype frame size");
    fn.words = reader.array(int(), (pc) => ({
      word: Number(reader.uint(4)),
      pc,
      offset: reader.offset - 4,
    }));
    fn.constants = reader.array(int(), readConstant);
    const readUpvalues = () => {
      if (nups !== null)
        return reader.array(nups, (index) => ({ index, name: null }));
      const count = int();
      reader.check(count <= 255, "upvalue index exceeds byte operand range");
      return reader.array(count, (index) => {
        const descriptorOffset = reader.offset;
        const mode = reader.byte();
        const slot = reader.byte();
        reader.check(mode <= 1, "invalid capture mode");
        const capture = {
          index,
          mode: mode ? "stack" : "upvalue",
          slot,
          name: null,
          descriptorOffset,
        };
        if (modern) capture.kind = reader.byte();
        return capture;
      });
    };
    const readChildren = () =>
      reader.array(int(), () => readFunction(fn, depth + 1).id);
    if (old) {
      fn.children = readChildren();
      fn.upvalues = readUpvalues();
    } else {
      fn.upvalues = readUpvalues();
      fn.children = readChildren();
    }
    if (version === "5.2") {
      source = readString()?.value ?? null;
      fn.source = source;
    }
    const lineCount = int();
    reader.check(
      lineCount === 0 || lineCount === fn.words.length,
      "line table length does not match instructions",
    );
    const lines = modern
      ? reader.array(lineCount, () => reader.take(1).readInt8())
      : reader.array(lineCount, int);
    if (modern) {
      let previousPc = -1;
      const absoluteLines = new Map(reader.array(int(), () => {
        const pc = int(), line = int();
        reader.check(pc > previousPc && pc < lines.length && lines[pc] === -128,
          "invalid absolute line record");
        previousPc = pc;
        return [pc,line];
      }));
      let line = startLine;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] === -128) {
          reader.check(absoluteLines.has(i), "missing absolute line record");
          line = absoluteLines.get(i);
        } else line += lines[i];
        reader.check(line >= 0, "invalid source line");
        lines[i] = line;
      }
    }
    fn.locals = reader.array(int(), () => {
      const name = readString()?.value ?? null;
      const startPc = int();
      const endPc = int();
      reader.check(
        startPc <= endPc && endPc <= fn.words.length,
        "invalid local scope range",
      );
      return { name, startPc, endPc };
    });
    const uvNames = int();
    reader.check(uvNames <= fn.upvalues.length, "too many upvalue names");
    for (let i = 0; i < uvNames; i++)
      fn.upvalues[i].name = readString()?.value ?? null;
    fn.lines = lines;
    fn.range = { start: offset, end: reader.offset, startLine, endLine };
    return fn;
  }
  const root = readFunction(null, 0);
  reader.check(
    rootUpvalues === null || rootUpvalues === root.upvalues.length,
    "inconsistent root upvalue count",
  );
  if (version === "5.2") {
    for (const fn of functions) {
      if (fn.source === null && fn.parent !== null)
        fn.source = functions[Number(fn.parent.slice(1))].source;
    }
  }
  return { functions, root: root.id, endian: reader.le ? "little" : "big" };
}
