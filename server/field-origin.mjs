import {
  scalarFieldAccess,
  x86Carrier,
  wideX86,
} from "../Sources/GhostIntelligence/layout.mjs";

const canon = (r) => x86Carrier(r.replace(/^w(\d+)$/, "x$1"));
const unknown = (reason, at) => ({ kind: "unknown", reason, at });
export function fieldOrigin(report, ix, fn, anchor, depth, limit) {
  const arm = report.info.architecture === "arm64";
  if (!arm && report.info.architecture !== "x86_64")
    throw Error("Field traces support ARM64 and x86-64");
  const abi = report.info.abiHint;
  const params =
    arm && abi === "Apple ARM64"
      ? Array.from({ length: 8 }, (_, i) => "x" + i)
      : abi === "Microsoft x64"
        ? ["rcx", "rdx", "r8", "r9"]
        : !arm && /System V/i.test(abi)
          ? ["rdi", "rsi", "rdx", "rcx", "r8", "r9"]
          : [];
  const row = ix.insByAddr.get(anchor);
  const access =
    row &&
    BigInt(anchor) >= BigInt(fn.address) &&
    BigInt(anchor) < BigInt(fn.end) &&
    !row.resolution &&
    scalarFieldAccess(row, report.info.architecture);
  if (access?.mode !== "write")
    throw Error(
      "Anchor must be a decoded scalar field write in the selected function",
    );
  function origin(f, pc, operand, pointer) {
    if (/^#?-?(?:0x[\da-f]+|\d+)$/i.test(operand))
      return { kind: "constant", value: operand };
    if (/^[wx]zr$/.test(operand)) return { kind: "constant", value: "0" };
    let reg = canon(operand);
    const block = f.cfg?.nodes?.find(
      (b) => BigInt(b.address) <= BigInt(pc) && BigInt(pc) < BigInt(b.end),
    );
    if (!block || !f.cfg.reachable?.includes(block.address))
      return unknown("unreachable or missing block", pc);
    const ins = ix.instructionsIn(block.address, pc, 4097);
    if (ins.length > 4096) return unknown("instruction budget", pc);
    let end = BigInt(pc);
    for (let i = ins.length - 1; i >= 0; i--) {
      const r = ins[i];
      if (
        BigInt(r.address) + BigInt(r.size) !== end ||
        r.resolution ||
        r.flow === "call" ||
        !Array.isArray(r.writes)
      )
        return unknown("incomplete instruction or call boundary", r.address);
      end = BigInt(r.address);
      if (!r.writes.some((w) => canon(w) === reg)) continue;
      const [dst, src] = r.operands.split(", ");
      if (r.mnemonic !== "mov" || canon(dst) !== reg || !src)
        return unknown("computed or conditional definition", r.address);
      if (/^#?-?(?:0x[\da-f]+|\d+)$/i.test(src)) {
        const wide = arm ? /^x\d+$/.test(dst) : wideX86.test(dst);
        const low = arm
          ? /^w\d+$/.test(dst)
          : /^(?:e(?:ax|bx|cx|dx|di|si)|r(?:[89]|1[0-5])d)$/.test(dst);
        if (!wide && !low)
          return unknown("partial-width immediate write", r.address);
        const raw = src.replace(/^#/, ""),
          v = raw.startsWith("-") ? -BigInt(raw.slice(1)) : BigInt(raw);
        return {
          kind: "constant",
          value: BigInt.asUintN(wide ? 64 : 32, v).toString(),
          at: r.address,
        };
      }
      if (
        !(arm
          ? /^x\d+$/.test(src) && /^x\d+$/.test(dst)
          : wideX86.test(src) && wideX86.test(dst))
      )
        return unknown(
          pointer
            ? "partial pointer or memory load"
            : "partial-width or memory value",
          r.address,
        );
      reg = canon(src);
    }
    if (
      end !== BigInt(f.address) ||
      f.cfg.edges?.some((e) => e.to === f.address)
    )
      return unknown("predecessor value or control-flow join", block.address);
    const index = params.indexOf(reg);
    return index < 0
      ? unknown("entry register outside known ABI", f.address)
      : { kind: "argument", index, register: reg, function: f.address };
  }
  const object = origin(fn, anchor, access.base, true);
  const value = origin(
    fn,
    anchor,
    access.reg ?? row.operands.split(",")[0],
    false,
  );
  const paths = [],
    queue = [{ fn, object, value, path: [] }];
  let truncated = false;
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (
      ![item.object, item.value].some(
        (s) => s.kind === "argument" && s.function === item.fn.address,
      )
    )
      continue;
    const callers = ix.callersOf.get(item.fn.address) ?? [];
    if (item.path.length >= depth) {
      truncated ||= callers.length > 0;
      continue;
    }
    for (const call of callers) {
      if (paths.length >= limit) {
        truncated = true;
        break;
      }
      const site = ix.insByAddr.get(call.from);
      if (
        !site ||
        site.flow !== "call" ||
        site.resolution ||
        site.target !== item.fn.address
      )
        continue;
      const caller = ix.fnByAddr.get(call.caller);
      if (
        !caller ||
        !caller.cfg?.nodes?.some(
          (b) =>
            caller.cfg.reachable?.includes(b.address) &&
            BigInt(b.address) <= BigInt(call.from) &&
            BigInt(call.from) < BigInt(b.end),
        )
      )
        continue;
      const lift = (s, pointer) =>
        s.kind === "argument" && s.function === item.fn.address
          ? origin(caller, call.from, s.register, pointer)
          : s;
      const step = {
        caller: caller.address,
        call: call.from,
        callee: item.fn.address,
      };
      const next = {
        fn: caller,
        object: lift(item.object, true),
        value: lift(item.value, false),
        path: [step, ...item.path],
      };
      paths.push({ calls: next.path, object: next.object, value: next.value });
      if (!item.path.some((p) => p.caller === caller.address)) queue.push(next);
      else truncated = true;
    }
  }
  return {
    write: anchor,
    offset: access.offset,
    width: access.width,
    object,
    value,
    paths,
    truncated,
    limits: [
      "Static ABI register provenance. Distinct argument positions may point to the same allocation.",
    ],
  };
}
