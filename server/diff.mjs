export function diffIntervals(
  left,
  first,
  right,
  second,
  offset,
  limit,
  view = "assembly",
) {
  if (!["assembly", "pseudocode"].includes(view))
    throw Error("Unknown comparison view");
  const pseudo = view === "pseudocode";
  const rows = (report, fn) =>
    pseudo
      ? fn.semantic?.status === "modeled"
        ? fn.semantic.lines
        : fn.pseudocode
      : report.instructions.filter(
          (i) =>
            BigInt(i.address) >= BigInt(fn.address) &&
            BigInt(i.address) < BigInt(fn.end),
        );
  const a = rows(left, first),
    b = rows(right, second),
    items = [];
  let total = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const key = pseudo ? "text" : "bytes";
    if (a[i]?.[key] === b[i]?.[key]) continue;
    if (total >= offset && items.length < limit)
      items.push({ ordinal: i, before: a[i] ?? null, after: b[i] ?? null });
    total++;
  }
  return {
    view,
    criterion: pseudo
      ? "pseudocode ordinal and text"
      : "instruction ordinal and bytes",
    beforeStatus: first.semantic?.status ?? "legacy",
    afterStatus: second.semantic?.status ?? "legacy",
    limitations: ["Insertions shift later ordinal comparisons."],
    items,
    total,
    next: offset + items.length < total ? offset + items.length : null,
  };
}
