import {
  scalarFieldAccess,
  x86Carrier,
} from "../Sources/GhostIntelligence/layout.mjs";
import { indexOf } from "./efficiency/common.mjs";

// Follow register dependencies from the first unsupported instruction within
// a straight-line suffix. Stop at opaque effects or control-flow boundaries.
export function partialResult(report, fn) {
  const first = fn.firstBlocker;
  if (!first) return null;
  const ix = indexOf(report),
    ins = ix.insByAddr.get(first.address),
    arch = report.info.architecture;
  const out = {
    ...first,
    outputImpact: { returnValue: "unknown", callerMemory: "unknown" },
    evidence: [],
  };
  if (!ins || first.kind === "function" || !["arm64", "x86_64"].includes(arch))
    return out;
  const canon = (r) =>
    r === "eflags" ? "rflags" : x86Carrier(r.replace(/^w(\d+)$/, "x$1"));
  const block = fn.cfg?.nodes?.find(
    (b) =>
      BigInt(b.address) <= BigInt(ins.address) &&
      BigInt(ins.address) < BigInt(b.end),
  );
  if (!block) return out;
  const regs = new Set(),
    memory = out.outputImpact;
  const pure =
    /^(?:nop|mov|movz|movn|movk|movzx|movsx|rbit|rev|bswap|lsr|lsl|asr|shl|shr|sar|and|orr|or|eor|xor|bic|cmp|ccmp|test|tst|cset|csel|set[a-z]+|add|sub|mul|neg|not)$/;
  let store = false,
    unknownMemory = false,
    expected = BigInt(ins.address);
  for (const r of ix.instructionsIn(ins.address, block.end, 1024)) {
    if (r.resolution || BigInt(r.address) !== expected || r.size <= 0)
      return out;
    expected += BigInt(r.size);
    if (r.flow === "call") {
      out.evidence.push({
        address: r.address,
        role: "unresolved call effects",
      });
      return out;
    }
    if (r.mnemonic === "ret") {
      if (r === ins) return out;
      memory.returnValue = regs.has(arch === "arm64" ? "x0" : "rax")
        ? "register dependency"
        : "no register dependency observed";
      memory.callerMemory = store
        ? "store may affect caller memory"
        : unknownMemory
          ? "unknown"
          : "no dependent store observed";
      out.evidence.push({
        address: r.address,
        role: "integer return register",
      });
      return out;
    }
    if (
      r.flow !== "next" ||
      !Array.isArray(r.reads) ||
      !Array.isArray(r.writes)
    )
      return out;
    const dependent = r === ins || r.reads.some((v) => regs.has(canon(v)));
    const access = scalarFieldAccess(r, arch);
    if (!access && !pure.test(r.mnemonic) && !r.operands.includes("["))
      return out;
    if (dependent && access?.mode === "write") {
      store = true;
      memory.callerMemory = "store may affect caller memory";
      if (out.evidence.length < 8)
        out.evidence.push({
          address: r.address,
          role: "dependent memory write",
        });
      // A later load could alias this store.
    } else if (
      dependent &&
      !access &&
      (/\[/.test(r.operands) || /^(?:push|pop|stos|movs)/.test(r.mnemonic))
    )
      unknownMemory = true;
    if (
      (store || unknownMemory) &&
      r !== ins &&
      (access?.mode === "read" || (!access && r.operands.includes("[")))
    )
      return out;
    for (const reg of r.writes) {
      if (dependent) regs.add(canon(reg));
      // Partial-width writes can preserve the unaffected lanes.
      else if (
        arch === "arm64" ||
        !/^(?:[abcd][hlx]|[sd]il|[sd]i|r\d+[bw])$/.test(reg)
      )
        regs.delete(canon(reg));
    }
  }
  return out;
}

export function recoveredLines(fn) {
  return (
    fn.integerLeafLines ??
    fn.stackFunctionLines ??
    fn.bufferFunctionLines ??
    fn.floatingPointLines
  );
}
