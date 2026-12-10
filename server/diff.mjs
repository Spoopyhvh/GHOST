import { indexOf } from "./efficiency/common.mjs";
// Identical unique CFG blocks anchor the comparison. Align each intervening
// sequence with a bounded edit-distance matrix; unrelated rows cost two gaps.
function blocks(rows, fn, keys) {
  const starts = new Set(fn.cfg?.nodes?.map((n) => n.address) ?? []);
  const groups = [];
  for (let i = 0; i < rows.length; i++) {
    if (!groups.length || starts.has(rows[i].address))
      groups.push({ start: i, end: i });
    groups.at(-1).end = i + 1;
  }
  return groups.map((g) => ({
    ...g,
    key: JSON.stringify(keys.slice(g.start, g.end)),
  }));
}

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
  const rows = (report, f) =>
    pseudo
      ? ((f.semantic?.status === "modeled" ? f.semantic.lines : f.pseudocode) ??
        [])
      : indexOf(report).instructionsIn(f.address, f.end);
  const a = rows(left, first),
    b = rows(right, second);
  function keys(report, items) {
    if (pseudo) return items.map((r) => r.text);
    const ix = indexOf(report);
    return items.map((r) =>
      JSON.stringify([
        r.bytes,
        r.resolution ?? null,
        r.flow === "call" && !r.resolution
          ? (ix.fnByAddr.get(r.target)?.name ?? null)
          : null,
      ]),
    );
  }
  const ak = keys(left, a),
    bk = keys(right, b);
  const aa = blocks(a, first, ak),
    bb = blocks(b, second, bk);
  function unique(groups) {
    const m = new Map();
    for (const g of groups) m.set(g.key, m.has(g.key) ? null : g);
    return m;
  }
  const leftBlocks = unique(aa),
    rightBlocks = unique(bb);
  let lastA = 0,
    lastB = 0,
    total = 0,
    budget = 2_000_000,
    ambiguous = false,
    limited = false;
  const items = [];
  function difference(x, y, uncertain) {
    if (total >= offset && items.length < limit)
      items.push({
        ordinal: total,
        before: x ?? null,
        after: y ?? null,
        change: !x ? "insert" : !y ? "delete" : "replace",
        ambiguous: uncertain,
      });
    total++;
  }
  function align(aEnd, bEnd) {
    let i = lastA,
      j = lastB;
    while (i < aEnd && j < bEnd && ak[i] === bk[j]) {
      if (ak[i] === ak[i + 1] || bk[j] === bk[j + 1]) ambiguous = true;
      i++;
      j++;
    }
    while (i < aEnd && j < bEnd && ak[aEnd - 1] === bk[bEnd - 1]) {
      if (ak[aEnd - 1] === ak[aEnd - 2] || bk[bEnd - 1] === bk[bEnd - 2])
        ambiguous = true;
      aEnd--;
      bEnd--;
    }
    const n = aEnd - i,
      m = bEnd - j,
      stride = m + 1;
    if (!n || !m) {
      while (i < aEnd) difference(a[i++], null, ambiguous);
      while (j < bEnd) difference(null, b[j++], ambiguous);
      return;
    }
    if ((n + 1) * stride > budget) {
      limited = true;
      ambiguous = true;
      while (i < aEnd) difference(a[i++], null, true);
      while (j < bEnd) difference(null, b[j++], true);
      return;
    }
    budget -= (n + 1) * stride;
    const dp = new Uint32Array((n + 1) * stride);
    const cost = (x, y) =>
      ak[x] === bk[y] ? 0 : pseudo || a[x].mnemonic === b[y].mnemonic ? 2 : 4;
    for (let x = n; x >= 0; x--)
      for (let y = m; y >= 0; y--) {
        const k = x * stride + y;
        dp[k] =
          x === n
            ? (m - y) * 2
            : y === m
              ? (n - x) * 2
              : Math.min(
                  dp[k + stride + 1] + cost(i + x, j + y),
                  2 + dp[k + 1],
                  2 + dp[k + stride],
                );
      }
    let x = 0,
      y = 0;
    while (x < n || y < m) {
      const k = x * stride + y;
      const pair =
        x < n && y < m && dp[k] === dp[k + stride + 1] + cost(i + x, j + y);
      const del = x < n && dp[k] === 2 + dp[k + stride],
        ins = y < m && dp[k] === 2 + dp[k + 1];
      const tie = Number(pair) + Number(del) + Number(ins) > 1;
      ambiguous ||= tie;
      if (pair) {
        if (ak[i + x] !== bk[j + y]) difference(a[i + x], b[j + y], tie);
        x++;
        y++;
      } else if (del) difference(a[i + x++], null, tie);
      else difference(null, b[j + y++], tie);
    }
  }
  for (const g of aa) {
    const match = rightBlocks.get(g.key);
    if (!leftBlocks.get(g.key) || !match) continue;
    if (match.start < lastB) {
      ambiguous = true;
      continue;
    }
    align(g.start, match.start);
    lastA = g.end;
    lastB = match.end;
  }
  align(a.length, b.length);
  return {
    view,
    criterion: "unique unchanged blocks and sequence edit distance",
    beforeStatus: first.semantic?.status ?? "legacy",
    afterStatus: second.semantic?.status ?? "legacy",
    ambiguous,
    limitations: limited
      ? [
          "Alignment budget reached. Unaligned spans are listed as deletions and insertions.",
        ]
      : [],
    items,
    total,
    next: offset + items.length < total ? offset + items.length : null,
  };
}
