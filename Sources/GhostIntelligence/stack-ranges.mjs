// Compare concrete intervals relative to the same function-entry stack
// pointer. The caller supplies a single function to establish that base.
export function stackAliases(fn, address) {
  if (fn.semantic?.status !== "modeled")
    return { status: "unresolved", rows: [] };
  const accesses = [];
  for (const row of fn.semantic.ir ?? []) {
    const m = row.memoryAccess;
    if (!m || !row.reachable || m.object !== "local-stack") continue;
    const start = m.entryRelativeOffset;
    const end = start + m.bytes;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(m.bytes) ||
        m.bytes <= 0 || !Number.isSafeInteger(end))
      return { status: "unresolved", rows: [] };
    accesses.push({ address: row.address, start, end, mode: m.access });
  }
  const selected = accesses.find((row) => row.address === address);
  if (!selected) return { status: "unresolved", rows: [] };
  const rows = [];
  for (const other of accesses) {
    if (other === selected) continue;
    const overlap = Math.max(0, Math.min(selected.end, other.end) - Math.max(selected.start, other.start));
    const relation = !overlap ? "disjoint" :
      selected.start === other.start && selected.end === other.end ? "identical-range" : "overlapping";
    rows.push([other.address, other.mode, other.start, other.end, relation, overlap]);
  }
  return { status: "available", selected, rows };
}
