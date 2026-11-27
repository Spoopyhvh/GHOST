const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class UnsupportedWasm extends Error {
  constructor(message, offset) {
    super(message);
    this.offset = offset;
  }
}

export class Reader {
  constructor(bytes, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  fail(message, offset = this.pos) {
    throw Error(`Malformed Wasm at 0x${offset.toString(16)}: ${message}`);
  }

  unsupported(message, offset = this.pos) {
    throw new UnsupportedWasm(message, offset);
  }

  peek() {
    if (this.pos >= this.end) this.fail("unexpected end of input");
    return this.bytes[this.pos];
  }

  byte() {
    const result = this.peek();
    this.pos++;
    return result;
  }

  sub(size) {
    if (size > this.end - this.pos)
      this.fail("declared size exceeds containing record");
    const result = new Reader(this.bytes, this.pos, this.pos + size);
    this.pos += size;
    return result;
  }

  leb(bits, signed) {
    const offset = this.pos;
    let result = 0n;
    for (let shift = 0; shift < bits; shift += 7) {
      const byte = this.byte();
      result |= BigInt(byte & 127) << BigInt(shift);
      if (byte & 128) continue;
      if (signed && byte & 64) result -= 1n << BigInt(shift + 7);
      const limit = 1n << BigInt(bits - Number(signed));
      if (result >= limit || result < (signed ? -limit : 0n))
        this.fail("LEB128 has invalid terminal bits", offset);
      return result;
    }
    this.fail("LEB128 exceeds width", offset);
  }

  u32() {
    return Number(this.leb(32, false));
  }

  vec(max, read) {
    const count = this.u32();
    if (count > max) this.unsupported("vector exceeds analysis budget");
    if (count > this.end - this.pos)
      this.fail("vector exceeds containing record");
    return Array.from({ length: count }, (_, index) => read(this, index));
  }

  name() {
    const size = this.u32();
    if (size > 1024) this.unsupported("name exceeds analysis budget");
    const child = this.sub(size);
    try {
      return decoder.decode(this.bytes.subarray(child.pos, child.end));
    } catch {
      this.fail("invalid UTF-8 name", child.pos);
    }
  }

  done() {
    if (this.pos !== this.end) this.fail("unconsumed bytes in bounded record");
  }
}

const valueTypes = new Map([
  [0x7f, "i32"],
  [0x7e, "i64"],
  [0x7d, "f32"],
  [0x7c, "f64"],
  [0x7b, "v128"],
  [0x70, "funcref"],
  [0x6f, "externref"],
]);

export function readValueType(reader) {
  const byte = reader.byte();
  const value = valueTypes.get(byte);
  if (!value)
    reader.unsupported(
      "value type is outside the supported profile",
      reader.pos - 1,
    );
  return value;
}

export function readBlockType(reader) {
  const byte = reader.peek();
  if (byte === 0x40) {
    reader.byte();
    return { empty: true };
  }
  if (valueTypes.has(byte)) return { result: readValueType(reader) };
  const index = Number(reader.leb(33, true));
  if (index < 0)
    reader.unsupported("block type is outside the supported profile");
  return { typeIndex: index };
}
