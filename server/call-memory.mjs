import {scalarFieldAccess, x86Carrier, wideX86} from "../Sources/GhostIntelligence/layout.mjs";

const carrier = reg => x86Carrier(reg.replace(/^w(\d+)$/, "x$1"));
const field = (row,arm) => scalarFieldAccess(row,arm ? "arm64" : "x86_64");
function contiguous(rows,start,end) {
  return rows.length && rows[0].address===start &&
    rows.every((r,i)=>r.size>0 && BigInt(r.address)+BigInt(r.size)===BigInt(rows[i+1]?.address??end) &&
      !r.resolution && Array.isArray(r.reads) && Array.isArray(r.writes));
}

// One unconditional store relative to an unchanged integer argument. Keep
// its instruction address; callers only need provenance, not an assumed value.
export function storeSummary(fn, rows, abi) {
  const arm=abi==="Apple ARM64";
  if (rows.length>32 || !contiguous(rows,fn.address,fn.end) ||
      !rows.length) return;
  while (rows.at(-1)?.mnemonic==="nop") rows=rows.slice(0,-1);
  if (rows.at(-1)?.mnemonic!=="ret" || rows.at(-1).operands!=="") return;
  const clobbers=new Set();
  let write;
  for (const row of rows.slice(0,-1)) {
    if (row.flow!=="next") return;
    const a=field(row,arm);
    if (a?.mode==="write" && (arm ? /^x[0-7]$/.test(a.base) :
        (abi==="Microsoft x64" ? ["rcx","rdx","r8","r9"] : ["rdi","rsi","rdx","rcx","r8","r9"]).includes(a.base)) && !clobbers.has(a.base) && !write)
      write={...a,at:row.address};
    else if (!(row.mnemonic==="nop" || row.mnemonic==="mov" &&
               /^[wx]\d+, (?:[wx]\d+|#-?(?:0x[\da-f]+|\d+))$/.test(row.operands))) return;
    for (const reg of row.writes) {
      if (["x30","lr","rsp","sp"].includes(carrier(reg))) return;
      clobbers.add(carrier(reg));
    }
  }
  return write && {...write,clobbers};
}

export function callMemory(fn, instructions, summaries, abi) {
  const arm=abi==="Apple ARM64";
  const result=[];
  const at=new Map(instructions.map(r=>[r.address,r]));
  const reachable=new Set(fn.cfg.reachable);
  for (const block of fn.cfg.nodes) {
    if (!reachable.has(block.address)) continue;
    const regs=new Map();
    const value=reg=>regs.get(reg) ?? reg+"@"+block.address;
    let last;
    for (let pc=BigInt(block.address);pc<BigInt(block.end);) {
      const row=at.get("0x"+pc.toString(16));
      if (!row || !(row.size>0) || !Array.isArray(row.writes) || !Array.isArray(row.reads)) break;
      pc+=BigInt(row.size);
      if (row.flow==="call") {
        const helper=!row.resolution && summaries.get(row.target);
        if (helper) {
          last={base:value(helper.base),offset:helper.offset,width:helper.width,
                call:row.address,store:helper.at};
          for (const r of helper.clobbers) regs.set(r,r+"@"+row.address);
        } else {
          if (last) last.uncertain=true;
          const volatile = arm ? Array.from({length:19},(_,i)=>"x"+i) :
            abi==="Microsoft x64" ? ["rax","rcx","rdx","r8","r9","r10","r11"] :
            ["rax","rcx","rdx","rdi","rsi","r8","r9","r10","r11"];
          for (const r of volatile) regs.set(r,r+"@"+row.address);
        }
        if (arm) regs.set("x30","lr@"+row.address);
        continue;
      }
      const a=!row.resolution && field(row,arm);
      if (a && last) {
        const same=value(a.base)===last.base;
        const overlaps=a.offset<last.offset+last.width && last.offset<a.offset+a.width;
        if (a.mode==="read" && (!same || overlaps)) {
          const exact=same && a.offset===last.offset && a.width===last.width && !last.uncertain;
          result.push({read:row.address,call:last.call,store:last.store,status:exact?"reaching":"possible alias or intervening write"});
        }
        if (a.mode==="write") {
          if (same && a.offset<=last.offset && a.offset+a.width>=last.offset+last.width) last=undefined;
          else if (!same || overlaps) last.uncertain=true;
        }
      }
      const parts=row.operands.split(", ");
      const wide=r=>arm ? /^x\d+$/.test(r) : wideX86.test(r);
      const copy=row.mnemonic==="mov" && parts.length===2 && parts.every(wide) ? parts : null;
      const source=copy && value(copy[1]);
      if (!a && last && !(copy || row.mnemonic==="nop" ||
        /^(add|sub|and|orr|eor|mov|cmp)$/.test(row.mnemonic) && !row.operands.includes("["))) last.uncertain=true;
      for (const reg of row.writes) regs.set(carrier(reg),carrier(reg)+"@"+row.address);
      if (copy && !row.resolution) regs.set(copy[0],source);
    }
  }
  return result;
}
