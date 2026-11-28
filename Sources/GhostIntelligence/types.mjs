// These constraints describe the bit-vector projection attached to a saved SSA
// definition. Source-language types cannot be read off a machine register.
const widths = new Set([8, 16, 32, 64]);
const extensionWidth = { b: 8, h: 16, w: 32 };

function interpretation(op, index, operationBits) {
  if (index === 0 && (op === "ashr" || op === "shr") && widths.has(operationBits))
    return [op === "ashr" ? "signed" : "unsigned", operationBits];
  if (index === 0 && /^[su]xt[bhw]$/.test(op))
    return [op[0] === "s" ? "signed" : "unsigned", extensionWidth[op[3]]];
  if (index === 1 && /^(add|sub)\.[su]xtw$/.test(op))
    return [op.endsWith("sxtw") ? "signed" : "unsigned", 32];
  if (index <= 1 && (op === "umaddl" || op === "umsubl"))
    return ["unsigned", 32];
  return null;
}

export function typeConstraints(fn) {
  const unavailable = (reason) => ({ status: "unavailable", reason, rows: [] });
  if (fn.semantic?.status !== "modeled")
    return unavailable("Complete scalar SSA is unavailable for this function.");
  const defs = fn.semantic.ssa;
  if (!Array.isArray(defs) || !defs.length)
    return unavailable("The saved function has no SSA definitions.");
  const rows = new Map();
  for (const d of defs) {
    if (!d || typeof d.id !== "string" || rows.has(d.id) ||
        typeof d.register !== "string" || typeof d.op !== "string" ||
        typeof d.address !== "string" || !Array.isArray(d.operands) ||
        !widths.has(d.width) || (d.operationBits != null && !widths.has(d.operationBits)))
      return unavailable("The saved SSA contains an invalid or ambiguous definition.");
    rows.set(d.id, {
      id: d.id, address: d.address, carrier: d.register, op: d.op,
      carrierBits: d.width,
      operationBits: ["input", "phi"].includes(d.op) ? null : d.operationBits ?? null,
      interpretation: "unknown", witnesses: [],
    });
  }
  for (const d of defs) {
    for (const [index, operand] of d.operands.entries()) {
      if (typeof operand !== "string")
        return unavailable("An SSA operand is malformed.");
      if (operand.startsWith("#")) continue;
      const row = rows.get(operand);
      if (!row) return unavailable("A referenced SSA definition is missing.");
      const use = interpretation(d.op, index, d.operationBits);
      if (!use) continue;
      const [kind, bits] = use;
      if (row.witnesses.some((w) => w.kind === kind && w.bits === bits)) continue;
      row.witnesses.push({ kind, bits, consumer: d.id, address: d.address });
      if (row.interpretation === "unknown") row.interpretation = kind;
      else if (row.interpretation !== kind) row.interpretation = "mixed";
    }
  }
  return { status: "available", rows: [...rows.values()] };
}
