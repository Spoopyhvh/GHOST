// Calling conventions constrain which integer registers can carry an
// argument. They do not determine which registers a source signature declares.
const abiCarriers = {
  "Apple ARM64": ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"],
  "System V AMD64 family": ["rdi", "rsi", "rdx", "rcx", "r8", "r9"],
  "Microsoft x64": ["rcx", "rdx", "r8", "r9"],
};
const low32 = {
  rdi: "edi", rsi: "esi", rdx: "edx", rcx: "ecx", r8: "r8d", r9: "r9d",
};
const completeWrites = new Set([
  "copy", "add", "sub", "mul", "and", "or", "xor", "shl", "shr", "ashr",
  "sxtb", "sxth", "sxtw", "uxtb", "uxth", "uxtw", "extract.unsigned",
  "address.low32", "address.u64", "umaddl", "umsubl",
]);
function unconditionalWrite(op) {
  return completeWrites.has(op) || /^(add|sub|and|or|xor)\.(lsl|lsr)$/.test(op) ||
    /^(add|sub)\.[su]xtw$/.test(op);
}

// The scalar pass can widen operations after following a candidate case.
// Neither that width nor the resulting inputs are signature evidence.
export function hasUnverifiedSwitch(fn) {
  return fn.semantic?.status !== "modeled" &&
    (Boolean(fn.switches?.length) || fn.cfg?.edges?.some((e) => e.kind === "case") === true);
}

// Keep a call only if the entry reaches its block without any table lookup.
// A default is the taken target of an ordinary direct conditional branch.
function directBlocks(fn) {
  const next = new Map();
  for (const edge of fn.cfg?.edges ?? []) {
    if (!["branch", "default", "fallthrough"].includes(edge.kind)) continue;
    if (!next.has(edge.from)) next.set(edge.from, []);
    next.get(edge.from).push(edge.to);
  }
  const seen = new Set([fn.address]);
  for (const block of seen)
    for (const to of next.get(block) ?? []) seen.add(to);
  return seen;
}

function matchesInstruction(row, index) {
  const ins = index.insByAddr.get(row?.address);
  return row?.reachable === true && ins && row.bytes === ins.bytes &&
    typeof row.bytes === "string" && row.bytes.length === ins.size * 2 &&
    row.fileOffset === ins.offset && row.decoded === ins.mnemonic && !ins.resolution;
}

function calleeReads(fn, index, names) {
  const sem = fn.semantic;
  if (sem?.status !== "modeled" || !Array.isArray(sem.inputs) ||
      !Array.isArray(sem.ssa) || !Array.isArray(sem.ir) || !Array.isArray(sem.references)) return [];
  if (sem.ssa.some((d) => !d || typeof d.id !== "string" || !Array.isArray(d.operands)))
    return [];
  const definitions = new Map(sem.ssa.map((d) => [d.id, d]));
  if (definitions.size !== sem.ssa.length) return [];
  const instructions = new Map(sem.ir.map((row) => [row.address, row]));
  const reads = new Map();
  for (const ref of sem.references) {
    const entry = definitions.get(ref.definition);
    if (entry?.op !== "input" || !sem.inputs.includes(entry.register) ||
        entry.address !== fn.address || entry.operands.length || ![32, 64].includes(entry.width)) continue;
    const carrier = names.get(entry.register);
    if (!carrier || reads.has(carrier)) continue;
    const ir = instructions.get(ref.address);
    if (!matchesInstruction(ir, index) || !ir.operands.includes(entry.register)) continue;
    const user = definitions.get(ref.user);
    // Phi/branch-only evidence needs a path-sensitive treatment. Use only
    // direct scalar definition operands or the explicitly linked return.
    if (!(ref.user === "return" && ir.op === "return") &&
        !(user && user.address === ref.address && user.op === ir.op && user.operands.includes(entry.id))) continue;
    reads.set(carrier, { kind: "callee-entry-use", carrier, entry: entry.id,
      use: ref.address, operation: ir.op, projectionBits: entry.width });
  }
  return [...reads.values()];
}

// Limit the backward walk to one uninterrupted suffix of a reachable block.
// Even an opaque instruction whose decoder writes list appears empty is a barrier.
function siteEvidence(fn, ir, position, index, target, names) {
  const call = ir[position], ins = index.insByAddr.get(call.address);
  const block = fn.cfg?.nodes?.find((b) => b.address === call.block);
  if (!block || BigInt(call.address) < BigInt(block.address) || BigInt(call.address) >= BigInt(block.end) ||
      !matchesInstruction(call, index) || ins.flow !== "call" || ins.target !== target ||
      !fn.cfg?.reachable?.includes(call.block)) return null;
  const writes = new Map();
  let barrier = "block-entry", cursor = BigInt(call.address);
  for (let i = position - 1; i >= 0; i--) {
    const row = ir[i];
    if (row.block !== call.block || BigInt(row.address) < BigInt(block.address)) break;
    if (position - i > 64) { barrier = "instruction-limit"; break; }
    const machine = index.insByAddr.get(row.address);
    if (!matchesInstruction(row, index) || machine.flow !== "next" ||
        BigInt(row.address) + BigInt(machine.size) !== cursor) {
      barrier = "control-transfer-or-incomplete-evidence";
      break;
    }
    cursor = BigInt(row.address);
    if (row.op === "nop" || row.op === "compare") continue;
    if (!unconditionalWrite(row.op)) { barrier = "unmodeled-or-partial-write"; break; }
    if (["shl", "sal", "shr", "sar"].includes(machine.mnemonic) && row.operands.at(-1) === "#0") {
      barrier = "zero-effective-x86-shift";
      break;
    }
    const dest = machine.operands.split(",")[0];
    const carrier = names.get(dest);
    if (!carrier || writes.has(carrier)) continue;
    if (!machine.writes.includes(dest) || !row.writes.some((r) => names.get(r) === carrier) ||
        row.valueBits !== (dest === carrier ? 64 : 32)) {
      barrier = "inconsistent-write-evidence";
      break;
    }
    writes.set(carrier, { carrier, at: row.address, writtenBits: row.valueBits });
  }
  return { kind: "direct-call", caller: fn.address, at: call.address, block: call.block,
    writes: [...writes.values()], backwardBoundary: barrier };
}

export function signatureEvidence(report, callee, index) {
  const abi = report.info?.abiHint;
  const format = report.info?.format;
  const supported = abi === "Apple ARM64" ? report.info.architecture === "arm64" && format === "Mach-O 64" :
    report.info?.architecture === "x86_64" &&
    ((abi === "Microsoft x64" && typeof format === "string" && format.startsWith("PE")) ||
     (abi === "System V AMD64 family" && ["ELF64", "Mach-O 64"].includes(format)));
  if (!supported) return { status: "unknown-abi", rows: [] };
  const names = new Map();
  for (const r of abiCarriers[abi]) {
    names.set(r, r);
    names.set(r.startsWith("x") ? "w" + r.slice(1) : low32[r], r);
  }
  const rows = calleeReads(callee, index, names);
  const calls = index.callersOf.get(callee.address) ?? [];
  const positions = new Map();
  let checked = 0;
  for (const xref of calls.slice(0, 256)) {
    const caller = index.fnByAddr.get(xref.caller);
    const ir = caller?.semantic?.ir;
    if (!Array.isArray(ir)) continue;
    if (!positions.has(caller))
      positions.set(caller, {
        offsets: new Map(ir.map((row, i) => [row.address, i])),
        direct: hasUnverifiedSwitch(caller) ? directBlocks(caller) : null,
      });
    const { offsets, direct } = positions.get(caller);
    const at = offsets.get(xref.from);
    if (at === undefined || (direct && !direct.has(ir[at].block))) continue;
    const evidence = siteEvidence(caller, ir, at, index, callee.address, names);
    if (evidence) { rows.push(evidence); checked++; }
  }
  return { abi, status: "observations", sourceArity: "unknown", variadic: "unknown",
    incomingReferences: calls.length, sitesWithEvidence: checked,
    referencesBeyondLimit: Math.max(0, calls.length - 256), rows };
}
