// Conditional observations about one register value along one straight-line path.
const memory = /^(w(?:[12]?\d|30|zr)|x(?:[12]?\d|30|zr)), \[(x(?:[12]?\d|30))(?:, #(-?(?:0x[\da-f]+|\d+)))?\]$/;
const narrow = /^(ldrb|ldurb|strb|sturb|ldrh|ldurh|strh|sturh)$/;
const ordinary = /^(ldr|ldur|str|stur)$/;
const preservesOtherRegisters = /^(mov|movk|movz|movn|add|sub|and|orr|eor|lsl|lsr|asr|ubfx|uxtb|uxth|sxtb|sxth|sxtw)$/;
const address = /^0x[\da-f]{1,16}$/i;

function carrier(name) {
  if (name === "fp") return "x29";
  if (name === "lr") return "x30";
  return name.replace(/^w/, "x");
}

function access(ins) {
  const m = ins.mnemonic;
  if (!ordinary.test(m) && !narrow.test(m)) return null;
  const match = memory.exec(ins.operands);
  if (!match || match[2] === "x29" || match[2] === "x30") return null;
  const [, reg, base, disp] = match;
  if (narrow.test(m) && reg[0] !== "w") return null;
  const offset = disp ? parseInt(disp) : 0;
  const width = m.endsWith("b") ? 1 : m.endsWith("h") ? 2 : reg[0] === "w" ? 4 : 8;
  const unscaled = m.startsWith("ldur") || m.startsWith("stur");
  if (unscaled ? offset < -256 || offset > 255 : offset < 0 || offset % width || offset / width > 4095)
    return null;
  const read = m.startsWith("ld");
  const dest = read && !reg.endsWith("zr") ? carrier(reg) : null;
  const writes = ins.writes.map(carrier).filter((r) => r !== "xzr");
  if (dest ? writes.length !== 1 || writes[0] !== dest : writes.length !== 0) return null;
  if (!ins.reads.some((r) => carrier(r) === base)) return null;
  return { base, offset, width, mode: read ? "read" : "write", dest };
}

export function objectLayout(info, fn, instructions) {
  const unavailable = (reason) => ({ status: "unavailable", reason, rows: [] });
  if (info?.architecture !== "arm64" || info.endianness !== "little")
    return unavailable("Requires a little-endian ARM64 report.");
  if (!Array.isArray(instructions) || instructions.length > 4096 || !Array.isArray(fn.cfg?.nodes) ||
      fn.cfg.nodes.length > 4096 || !Array.isArray(fn.cfg.reachable) || !address.test(fn.address) || !address.test(fn.end))
    return unavailable("Missing or oversized instruction or control-flow record.");
  const insAt = new Map();
  for (const ins of instructions) {
    if (!ins || !address.test(ins.address) || insAt.has(BigInt(ins.address)))
      return unavailable("Ambiguous instruction address.");
    insAt.set(BigInt(ins.address), ins);
  }

  const rows = [];
  const reachable = new Set(fn.cfg.reachable);
  let lastEnd = BigInt(fn.address);
  for (const block of fn.cfg.nodes) {
    if (!address.test(block.address) || !address.test(block.end)) return unavailable("Invalid block address.");
    const start = BigInt(block.address), end = BigInt(block.end);
    if (start < lastEnd || end > BigInt(fn.end) || end <= start || (start % 4n) || (end % 4n))
      return unavailable("Invalid or overlapping block range.");
    lastEnd = end;
    if (!reachable.has(block.address)) continue;
    if ((end - start) / 4n > BigInt(instructions.length))
      return unavailable("Incomplete block instruction evidence.");
    const groups = new Map();
    for (let pc = start; pc < end; pc += 4n) {
      const ins = insAt.get(pc);
      if (!ins || ins.size !== 4 || !/^[\da-f]{8}$/i.test(ins.bytes) ||
          !Array.isArray(ins.reads) || !Array.isArray(ins.writes) ||
          !ins.reads.every((r) => typeof r === "string") || !ins.writes.every((r) => typeof r === "string"))
        return unavailable("Incomplete instruction evidence.");
      if (ins.resolution) {
        groups.clear();
        continue;
      }
      const a = ins.flow === "next" && access(ins);
      if (a) {
        let group = groups.get(a.base);
        if (!group) {
          group = { firstAccess: ins.address, offsets: new Set(), accesses: [] };
          groups.set(a.base, group);
        }
        const wasSingle = group.offsets.size === 1;
        group.offsets.add(a.offset);
        const row = { block: block.address, base: a.base, firstAccess: group.firstAccess,
          offset: a.offset, bytes: a.width, access: a.mode, instruction: ins.address, encoding: ins.bytes,
          pattern: "single-offset" };
        rows.push(row);
        group.accesses.push(row);
        if (wasSingle && group.offsets.size === 2) {
          for (const previous of group.accesses) previous.pattern = "multiple-offsets";
        } else if (group.offsets.size > 1) {
          row.pattern = "multiple-offsets";
        }
        if (a.dest) groups.delete(a.dest);
        continue;
      }
      const dest = /^([wx](?:[12]?\d|30)), /.exec(ins.operands)?.[1];
      if (ins.flow === "next" && preservesOtherRegisters.test(ins.mnemonic) && dest &&
          ins.writes.length === 1 && carrier(ins.writes[0]) === carrier(dest))
        groups.delete(carrier(dest));
      else groups.clear();
    }
  }
  return { status: "available", rows };
}
