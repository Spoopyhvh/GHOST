export class JVMClassError extends Error {
  constructor(message, offset) {
    super(`JVM class at file offset ${offset} ${message}`);
    this.name = "JVMClassError";
    this.offset = offset;
  }
}

export class Reader {
  constructor(bytes, base = 0) {
    this.bytes = bytes;
    this.base = base;
    this.offset = 0;
  }

  fail(message) {
    throw new JVMClassError(message, this.position);
  }

  get position() {
    return this.base + this.offset;
  }

  get done() {
    return this.offset === this.bytes.length;
  }

  read(length) {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.bytes.length - this.offset)
      this.fail("contains a truncated or invalid field");
    const bytes = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return bytes;
  }

  child(length) {
    const position = this.position;
    return new Reader(this.read(length), position);
  }

  u8() { return this.read(1)[0]; }
  i8() { return this.read(1).readInt8(); }
  u16() { return this.read(2).readUInt16BE(); }
  i16() { return this.read(2).readInt16BE(); }
  u32() { return this.read(4).readUInt32BE(); }
  i32() { return this.read(4).readInt32BE(); }

  count(limit, table) {
    const length = this.u16();
    if (length > limit) this.fail(`exceeds the ${table} budget`);
    return length;
  }

  repeat(length, callback) {
    const items = [];
    for (let i = 0; i < length; i++) items.push(callback());
    return items;
  }

  finish() {
    if (!this.done) this.fail("contains unexpected bytes inside a bounded record");
  }

  modifiedUTF8() {
    const start = this.position;
    const bytes = this.read(this.u16());
    const units = [];
    function invalid() {
      throw new JVMClassError("contains malformed modified UTF-8", start);
    }
    for (let i = 0; i < bytes.length;) {
      const lead = bytes[i++];
      if (lead >= 1 && lead <= 0x7f) units.push(lead);
      else if (lead >= 0xc0 && lead <= 0xdf) {
        const tail = bytes[i++];
        if (tail === undefined || (tail & 0xc0) !== 0x80) invalid();
        const value = (lead & 31) * 64 + (tail & 63);
        if (value !== 0 && value < 0x80) invalid();
        units.push(value);
      } else if (lead >= 0xe0 && lead <= 0xef) {
        const mid = bytes[i++], tail = bytes[i++];
        if (tail === undefined || (mid & 0xc0) !== 0x80 || (tail & 0xc0) !== 0x80) invalid();
        const value = (lead & 15) * 4096 + (mid & 63) * 64 + (tail & 63);
        if (value < 0x800) invalid();
        units.push(value);
      } else invalid();
    }
    let text = "";
    for (let start = 0; start < units.length; start += 512)
      text += String.fromCharCode(...units.slice(start, start + 512));
    return text;
  }
}
