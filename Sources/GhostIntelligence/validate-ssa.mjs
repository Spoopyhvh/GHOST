// Structural validation on demand. This checks a saved graph. Authenticity
// of machine-code proofs is checked separately by replaying the capture.
export function validateSSA(fn) {
  const sem = fn.semantic;
  const invalid = (reason, address = fn.address) => ({ status: "invalid", address, reason });
  if (sem?.status !== "modeled")
    return { status: "unavailable", reason: "The function has no complete scalar model." };
  const blocks = fn.cfg?.nodes, edges = fn.cfg?.edges;
  if (!Array.isArray(blocks) || blocks.length > 256 || !Array.isArray(edges) ||
      !Array.isArray(sem.ir) || sem.ir.length > 1024 || !Array.isArray(sem.ssa) ||
      sem.ssa.length > 65536)
    return invalid("Missing graph or semantic validation budget exceeded.");
  const hex = /^0x[0-9a-f]{1,16}$/;
  if (edges.length > 16384 || blocks.some((b) => !b || !hex.test(b.address) || !hex.test(b.end)))
    return invalid("Invalid block interval or edge budget exceeded.");
  const ids = new Map(blocks.map((block, i) => [block.address, i]));
  const entry = ids.get(fn.address);
  if (entry === undefined || ids.size !== blocks.length)
    return invalid("The CFG entry or block identities are inconsistent.");
  const preds = blocks.map(() => new Set()), succ = blocks.map(() => new Set());
  for (const edge of edges) {
    if (!edge) return invalid("Missing CFG edge.");
    const a = ids.get(edge.from), b = ids.get(edge.to);
    if (a === undefined || b === undefined) return invalid("Unknown direct edge endpoint.");
    preds[b].add(a);
    succ[a].add(b);
  }
  const pending = [entry], reached = new Set();
  while (pending.length) {
    const b = pending.pop();
    if (reached.has(b)) continue;
    reached.add(b);
    for (const to of succ[b]) pending.push(to);
  }
  const bit = (i) => 1n << BigInt(i);
  const all = [...reached].reduce((mask, b) => mask | bit(b), 0n);
  const dom = blocks.map((_, b) => b === entry ? bit(entry) : all);
  let changed;
  do {
    changed = false;
    for (const b of reached) {
      if (b === entry) continue;
      let mask = all;
      for (const p of preds[b]) if (reached.has(p)) mask &= dom[p];
      mask |= bit(b);
      if (dom[b] !== mask) { dom[b] = mask; changed = true; }
    }
  } while (changed);

  const sites = new Map();
  for (const ins of sem.ir) {
    if (!ins) return invalid("Missing instruction site.");
    const b = ids.get(ins.block);
    if (b === undefined || !hex.test(ins.address) || sites.has(ins.address) ||
        ins.reachable !== reached.has(b)) return invalid("Invalid instruction site or reachability.", ins.address);
    const block = blocks[b];
    if (!hex.test(block.address) || !hex.test(block.end) ||
        BigInt(ins.address) < BigInt(block.address) || BigInt(ins.address) >= BigInt(block.end))
      return invalid("Instruction lies outside its reported basic block.", ins.address);
    sites.set(ins.address, { b, ins });
  }
  const defs = new Map();
  for (const d of sem.ssa) {
    if (!d) return invalid("Missing definition.");
    const site = sites.get(d.address);
    if (!site || !reached.has(site.b) || typeof d.id !== "string" || defs.has(d.id) ||
        !Array.isArray(d.operands) || !Array.isArray(d.predecessors) ||
        ![8,16,32,64].includes(d.width))
      return invalid("Invalid SSA definition identity, width or location.", d.address);
    const synthetic = d.op === "phi" || d.op === "input";
    if (synthetic ? blocks[site.b].address !== d.address : !site.ins.writes?.includes(d.register))
      return invalid("Definition lacks an instruction write or a block entry.", d.address);
    if (d.op === "input" && (site.b !== entry || d.operands.length))
      return invalid("Input definition must originate at entry.", d.address);
    if (d.op !== "phi" && d.predecessors.length)
      return invalid("Unexpected predecessor labels on a non-phi definition.", d.address);
    defs.set(d.id, { d, b: site.b, synthetic });
  }
  for (const { d, b } of defs.values()) {
    const phi = d.op === "phi";
    if (phi) {
      const expected = new Set([...preds[b]].filter((p) => reached.has(p)).map((p) => blocks[p].address));
      if (b === entry) expected.add("entry");
      if (d.operands.length !== expected.size || d.predecessors.length !== expected.size ||
          !d.predecessors.every((p) => expected.delete(p)))
        return invalid("Phi incoming labels must cover each reachable predecessor once.", d.address);
    }
    for (const [i, operand] of d.operands.entries()) {
      if (typeof operand !== "string") return invalid("Invalid SSA operand.", d.address);
      if (operand.startsWith("#")) {
        if (phi || !/^#(?:0|[1-9][0-9]{0,19})$/.test(operand) ||
            BigInt(operand.slice(1)) > 0xffffffffffffffffn)
          return invalid("Invalid literal or missing SSA input on a phi edge.", d.address);
        continue;
      }
      const source = defs.get(operand), label = d.predecessors[i];
      if (!source || (phi && (source.d.register !== d.register || source.d.width !== d.width)))
        return invalid("Missing SSA definition or incompatible phi input.", d.address);
      if (label === "entry") {
        if (source.d.op !== "input") return invalid("Entry edge requires an input definition.", d.address);
        continue;
      }
      const useBlock = phi ? ids.get(label) : b;
      if (!(dom[useBlock] & bit(source.b)) || (!phi && source.b === b && !source.synthetic &&
          BigInt(source.d.address) >= BigInt(d.address)))
        return invalid("Definition does not dominate its use or incoming edge.", d.address);
    }
  }
  return { status: "validated", reachableBlocks: reached.size, definitions: defs.size,
    scope: "Definition sites, dominance, operand references and phi predecessor edges." };
}
