import { Reader, floatValue } from "./chunk-reader.mjs";

export function readJit(reader, formatVersion) {
  const flags = reader.uleb();
  reader.check(
    (flags & ~(formatVersion === 1 ? 7 : 31)) === 0,
    "unknown LuaJIT chunk flags",
  );
  reader.le = !(flags & 1);
  const stripped = !!(flags & 2);
  const source = stripped ? null : reader.text(reader.uleb()).value;
  const functions = [];
  const pending = [];
  const primitive = (tag) => ({
    type: tag ? "boolean" : "nil",
    value: tag ? tag === 2 : null,
  });
  const rawNumber = (low, high) => {
    const bits = Buffer.alloc(8);
    bits.writeUInt32LE(low);
    bits.writeUInt32LE(high, 4);
    return {
      type: "number",
      value: floatValue(bits.readDoubleLE()),
      bits: "0x" + bits.readBigUInt64LE().toString(16).padStart(16, "0"),
    };
  };
  for (;;) {
    const offset = reader.offset;
    const size = reader.uleb();
    if (size === 0) break;
    reader.check(functions.length < 512, "prototype budget exceeded");
    const start = reader.offset;
    reader.take(size);
    const prototype = new Reader(reader.bytes, {
      offset: start,
      limit: start + size,
      le: reader.le,
      quota: reader.quota,
    });
    const id = "f" + functions.length;
    const fn = {
      id,
      name: "prototype " + id,
      parent: null,
      source,
      locals: [],
      children: [],
    };
    const protoFlags = prototype.byte();
    fn.parameters = prototype.byte();
    fn.maxStack = prototype.byte();
    prototype.check(
      fn.parameters <= fn.maxStack,
      "invalid prototype frame size",
    );
    fn.variadic = !!(protoFlags & 2);
    const upvalueCount = prototype.byte();
    const gcCount = prototype.uleb();
    const numCount = prototype.uleb();
    const codeCount = prototype.uleb();
    const debugSize = stripped ? 0 : prototype.uleb();
    const startLine = debugSize ? prototype.uleb() : null;
    const lineSpan = debugSize ? prototype.uleb() : 0;
    fn.range = {
      start: offset,
      end: reader.offset,
      startLine,
      endLine: startLine === null ? null : startLine + lineSpan,
    };
    fn.words = prototype.array(codeCount, (pc) => ({
      word: Number(prototype.uint(4)),
      pc,
      offset: prototype.offset - 4,
    }));
    fn.upvalues = prototype.array(upvalueCount, (index) => {
      const descriptorOffset = prototype.offset;
      const packed = Number(prototype.uint(2));
      return {
        index,
        mode: packed & 0x8000 ? "stack" : "upvalue",
        slot: packed & 0x8000 ? packed & 0xff : packed,
        immutable: !!(packed & 0x4000),
        name: null,
        descriptorOffset,
      };
    });
    function tableEntry() {
      const tag = prototype.uleb();
      if (tag < 3) return primitive(tag);
      if (tag === 3)
        return { type: "integer", value: String(prototype.uleb() | 0) };
      if (tag === 4) return rawNumber(prototype.uleb(), prototype.uleb());
      return { type: "string", ...prototype.text(tag - 5) };
    }
    function gcEntry() {
      const tag = prototype.uleb();
      if (tag === 0) {
        const child = pending.pop();
        prototype.check(child !== undefined, "missing LuaJIT child prototype");
        child.parent = fn.id;
        fn.children.push(child.id);
        return { type: "prototype", value: child.id };
      }
      if (tag === 1) {
        const narray = prototype.uleb(),
          nhash = prototype.uleb();
        return {
          type: "table",
          array: prototype.array(narray, tableEntry),
          hash: prototype.array(nhash, () => ({
            key: tableEntry(),
            value: tableEntry(),
          })),
        };
      }
      if (tag < 5) {
        const low = prototype.uleb(),
          high = prototype.uleb();
        if (tag === 4) {
          return {
            type: "complex",
            real: rawNumber(low, high),
            imag: rawNumber(prototype.uleb(), prototype.uleb()),
          };
        }
        let value = (BigInt(high) << 32n) | BigInt(low);
        if (tag === 2) value = BigInt.asIntN(64, value);
        return {
          type: tag === 2 ? "int64" : "uint64",
          value: value.toString(),
        };
      }
      return { type: "string", ...prototype.text(tag - 5) };
    }
    fn.constants = prototype
      .array(gcCount, (ordinal) => {
        const index = gcCount - ordinal - 1; // KGC references address constants in reverse serialization order.
        return {
          id: "gc" + index,
          index,
          pool: "gc",
          offset: prototype.offset,
          ...gcEntry(),
        };
      })
      .reverse();
    fn.constants.push(
      ...prototype.array(numCount, (index) => {
        const pos = prototype.offset;
        const packed = prototype.uleb(0x1ffffffff);
        const lo = Math.floor(packed / 2);
        const number =
          packed % 2
            ? rawNumber(lo, prototype.uleb())
            : { type: "integer", value: String(lo | 0) };
        return {
          id: "num" + index,
          index,
          pool: "numeric",
          offset: pos,
          ...number,
        };
      }),
    );
    fn.lines = [];
    if (debugSize) {
      const debug = new Reader(reader.bytes, {
        offset: prototype.offset,
        limit: prototype.offset + debugSize,
        le: reader.le,
        quota: reader.quota,
      });
      prototype.take(debugSize);
      const width = lineSpan < 256 ? 1 : lineSpan < 65536 ? 2 : 4;
      fn.lines = debug.array(
        codeCount,
        () => startLine + Number(debug.uint(width)),
      );
      for (const uv of fn.upvalues) uv.name = debug.cstring();
      // Local debug variables use a reserved one-byte marker or a nul string.
      let startPc = 0;
      const markerNames = [
        "(for index)",
        "(for limit)",
        "(for step)",
        "(for generator)",
        "(for state)",
        "(for control)",
      ];
      while (debug.offset < debug.limit) {
        const marker = debug.byte();
        if (marker === 0) break;
        let name = markerNames[marker - 1];
        if (name === undefined) {
          debug.offset--;
          name = debug.cstring();
        }
        startPc += debug.uleb();
        const endPc = startPc + debug.uleb();
        debug.check(
          endPc <= codeCount + 1 && --debug.quota.items >= 0,
          "invalid debug local range or item budget",
        );
        fn.locals.push({
          name,
          startPc: Math.max(0, startPc - 1),
          endPc: Math.max(0, endPc - 1),
        });
      }
      debug.check(
        debug.offset === debug.limit,
        "unconsumed LuaJIT debug bytes",
      );
    }
    prototype.check(
      prototype.offset === prototype.limit,
      "prototype size mismatch",
    );
    functions.push(fn);
    pending.push(fn);
  }
  reader.check(
    pending.length === 1,
    "missing root or unlinked LuaJIT prototypes",
  );
  const root = pending[0];
  root.name = "<chunk>";
  return {
    functions: functions.reverse(),
    root: root.id,
    endian: reader.le ? "little" : "big",
    stripped,
    flags,
  };
}
