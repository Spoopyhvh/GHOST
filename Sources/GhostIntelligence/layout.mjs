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

const aliases = {eax:"rax",ax:"rax",al:"rax",ah:"rax",ebx:"rbx",bx:"rbx",bl:"rbx",bh:"rbx",
  ecx:"rcx",cx:"rcx",cl:"rcx",ch:"rcx",edx:"rdx",dx:"rdx",dl:"rdx",dh:"rdx",edi:"rdi",di:"rdi",
  dil:"rdi",esi:"rsi",si:"rsi",sil:"rsi",ebp:"rbp",esp:"rsp"};
export const x86Carrier = reg => aliases[reg] ?? reg.replace(/^(r\d+)[dwb]$/, "$1");
export const wideX86 = /^(?:r(?:ax|bx|cx|dx|di|si|[89]|1[0-5]))$/;
function x86Access(row) {
  const operators = {add:"+",sub:"-",and:"&",or:"|",xor:"^"};
  const operator = operators[row.mnemonic];
  if (row.mnemonic !== "mov" && row.mnemonic !== "movzx" && !operator) return;
  const args=row.operands.split(", ");
  if (args.length!==2) return;
  const store=args[0].includes(" ptr ");
  const m=/^(byte|word|dword|qword) ptr \[(\w+)(?: ([+-]) (0x[0-9a-f]+|[0-9]+))?\]$/.exec(args[store?0:1]);
  if (!m || !wideX86.test(m[2]) || !row.reads.includes(m[2])) return;
  const reg=args[store?1:0];
  if (store && (operator || row.mnemonic!=="mov")) return;
  if (!wideX86.test(x86Carrier(reg)) && !(store && /^-?(?:0x[0-9a-f]+|[0-9]+)$/.test(reg))) return;
  const writes=row.writes.filter(r=>r!=="rflags" && r!=="eflags").map(x86Carrier);
  if (store ? writes.length!==0 : writes.length!==1 || writes[0]!==x86Carrier(reg)) return;
  return {reg,operator,dest:store ? null : x86Carrier(reg),mode:store?"write":"read",base:m[2],width:{byte:1,word:2,dword:4,qword:8}[m[1]],
    offset:(m[3]==="-"?-1:1)*Number(m[4]??0)};
}

export function scalarFieldAccess(ins, architecture="arm64") {
  if (architecture==="x86_64") return x86Access(ins);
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
  const arm = info?.architecture==="arm64";
  if ((!arm && info?.architecture!=="x86_64") || info.endianness!=="little")
    return unavailable("Requires a little-endian ARM64 or x86-64 report.");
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
    if (start < lastEnd || end > BigInt(fn.end) || end <= start || (arm && (start % 4n || end % 4n)))
      return unavailable("Invalid or overlapping block range.");
    lastEnd = end;
    if (!reachable.has(block.address)) continue;
    if (end - start > BigInt(instructions.length) * (arm ? 4n : 15n))
      return unavailable("Incomplete block instruction evidence.");
    const groups = new Map();
    for (let pc = start; pc < end;) {
      const ins = insAt.get(pc);
      if (!ins || !Number.isInteger(ins.size) || ins.size<1 || ins.size>(arm ? 4 : 15) ||
          (arm && ins.size!==4) || pc+BigInt(ins.size)>end || typeof ins.bytes!=="string" ||
          ins.bytes.length!==ins.size*2 || !/^[\da-f]+$/i.test(ins.bytes) ||
          !Array.isArray(ins.reads) || !Array.isArray(ins.writes) ||
          !ins.reads.every((r) => typeof r === "string") || !ins.writes.every((r) => typeof r === "string"))
        return unavailable("Incomplete instruction evidence.");
      pc+=BigInt(ins.size);
      if (ins.resolution) {
        groups.clear();
        continue;
      }
      const a = ins.flow === "next" && scalarFieldAccess(ins,info.architecture);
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
        if (!arm) {
          row.operand=a.reg;
          if (a.operator) row.operator=a.operator;
        }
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
      if (!arm && ins.flow==="next" && ins.mnemonic==="mov" && !ins.operands.includes("[") &&
          ins.writes.length===1 && wideX86.test(x86Carrier(ins.writes[0]))) {
        groups.delete(x86Carrier(ins.writes[0]));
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
