// GHOST 9.2 Operation Efficiency: shared deterministic primitives.
import { createHash } from "node:crypto";

export const serverVersion = "10.0.0-dev.1";
// Bump when the shape or meaning of any cached compound result changes.
export const cacheSchema = 2;
export const responseFormat = "ghost-compact/1";

export function canonical(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
      .join(",") +
    "}"
  );
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export const digestOf = (value) => sha256(canonical(value)).slice(0, 16);

// Model token counts are only available from the client. GHOST reports an
// explicit estimate of four UTF-8 bytes per token next to the exact byte count.
export const bytesPerToken = 4;
export const estimateTokens = (bytes) => Math.ceil(bytes / bytesPerToken);

// Initial engineering budgets for the serialized tool result, in bytes.
export const detailBudgets = { brief: 4000, standard: 16000, detailed: 64000 };
export const detailLevels = Object.keys(detailBudgets);
export const detailCodes = { brief: 0, standard: 1, detailed: 2 };

export const hex = (v) => "0x" + BigInt(v).toString(16);

// ---------------------------------------------------------------------------
// Evidence references. A reference names evidence inside one project and one
// analysis revision. It is never a credential: the caller always supplies the
// project, which is authorized on every request, and shared records are
// re-checked before delivery.
//   fn:0x10            function summary        ins:0x10[-0x3c]  instructions
//   bytes:0x10-0x20    original approved bytes ir:0x10[-0x3c]   IR operations
//   ssa:0x10           SSA of the function     cfg:0x10         blocks + edges
//   pseudo:0x10        pseudocode lines        diag:0x10        diagnostics
//   xref:0x10          references to/from      blk:0x18         one basic block
//   lua:f2 luacfg:f2 luaconst:f2 luaop:f2      src:L3-L6        Lua source span
//   ev:<uuid>          shared evidence record  inv:<uuid>       shared investigation
//   proof:0x88:0x94    formal comparison replay (needs `other`)
// ---------------------------------------------------------------------------
const addr = "0x[0-9a-fA-F]{1,16}";
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const refPatterns = [
  ["fn", new RegExp(`^fn:(${addr})$`)],
  ["ins", new RegExp(`^ins:(${addr})(?:-(${addr}))?$`)],
  ["bytes", new RegExp(`^bytes:(${addr})-(${addr})$`)],
  ["ir", new RegExp(`^ir:(${addr})(?:-(${addr}))?$`)],
  ["expr", new RegExp(`^expr:(${addr})$`)],
  ["alias", new RegExp(`^alias:(${addr})$`)],
  ["mem", new RegExp(`^mem:(${addr})$`)],
  ["layout", new RegExp(`^layout:(${addr})$`)],
  ["signature", new RegExp(`^signature:(${addr})$`)],
  ["types", new RegExp(`^types:(${addr})$`)],
  ["ssa", new RegExp(`^ssa:(${addr})$`)],
  ["cfg", new RegExp(`^cfg:(${addr})$`)],
  ["blk", new RegExp(`^blk:(${addr})$`)],
  ["pseudo", new RegExp(`^pseudo:(${addr})$`)],
  ["diag", new RegExp(`^diag:(${addr})$`)],
  ["xref", new RegExp(`^xref:(${addr})$`)],
  ["lua", /^lua:(f[0-9]{1,8})$/],
  ["luacfg", /^luacfg:(f[0-9]{1,8})$/],
  ["luaconst", /^luaconst:(f[0-9]{1,8})$/],
  ["luaeffect", /^luaeffect:(f[0-9]{1,8})$/],
  ["luarel", /^luarel:(f[0-9]{1,8})$/],
  ["luasource", /^luasource:(f[0-9]{1,8})$/],
  ["luaop", /^luaop:(f[0-9]{1,8})$/],
  ["src", /^src:L([0-9]{1,7})(?:-L([0-9]{1,7}))?$/],
  ["ev", new RegExp(`^ev:(${uuid})$`)],
  ["inv", new RegExp(`^inv:(${uuid})$`)],
  ["proof", new RegExp(`^proof:(${addr}):(${addr})$`)],
];
export const refPattern = new RegExp(
  "^(?:" + refPatterns.map(([, r]) => r.source.slice(1, -1)).join("|") + ")$",
);
export function parseRef(text) {
  for (const [kind, pattern] of refPatterns) {
    const m = pattern.exec(text);
    if (m) return { kind, a: m[1], b: m[2] ?? null, text };
  }
  throw Error("Invalid evidence reference: " + String(text).slice(0, 40));
}

// The revision names the exact analysis a reference was issued against.
export function revisionId(projectId, reportRevision, engineRevision) {
  return `r:${projectId.slice(0, 12)}:${reportRevision}:${engineRevision ?? "legacy"}`;
}

// ---------------------------------------------------------------------------
// Per-report indexes. GhostMCP 9.1 scanned the full instruction and function
// arrays for each lookup; a compound request performs many lookups, so each
// loaded report gets one set of maps for its lifetime.
// ---------------------------------------------------------------------------
const indexes = new WeakMap();
export function indexOf(report) {
  let ix = indexes.get(report);
  if (ix) return ix;
  const fnByAddr = new Map();
  const ranges = [];
  for (const f of report.functions ?? []) {
    fnByAddr.set(f.address, f);
    ranges.push([BigInt(f.address), BigInt(f.end), f]);
  }
  ranges.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const insByAddr = new Map();
  const insOrder = [];
  for (const i of report.instructions ?? []) {
    if (!insByAddr.has(i.address)) insByAddr.set(i.address, i);
    insOrder.push([BigInt(i.address), i]);
  }
  insOrder.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  const containing = (va) => {
    const v = BigInt(va);
    let lo = 0, hi = ranges.length - 1, hit = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid][0] <= v) { hit = mid; lo = mid + 1; } else hi = mid - 1;
    }
    // Function intervals may nest or overlap; prefer the latest start that covers v.
    for (let k = hit; k !== null && k >= 0 && k > hit - 8; k--)
      if (ranges[k][0] <= v && v < ranges[k][1]) return ranges[k][2];
    return null;
  };
  const lowerBound = (v) => {
    let lo = 0, hi = insOrder.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (insOrder[mid][0] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const instructionsIn = (start, end, max = Infinity) => {
    const s = BigInt(start), e = BigInt(end), out = [];
    for (let k = lowerBound(s); k < insOrder.length && insOrder[k][0] < e && out.length < max; k++)
      out.push(insOrder[k][1]);
    return out;
  };
  const callsFrom = new Map(), callersOf = new Map(), xrefsTo = new Map(), xrefsFrom = new Map();
  for (const x of report.xrefs ?? []) {
    (xrefsTo.get(x.to) ?? xrefsTo.set(x.to, []).get(x.to)).push(x);
    (xrefsFrom.get(x.from) ?? xrefsFrom.set(x.from, []).get(x.from)).push(x);
    if (x.kind !== "call") continue;
    const caller = containing(x.from);
    if (!caller) continue;
    (callsFrom.get(caller.address) ?? callsFrom.set(caller.address, []).get(caller.address)).push(x);
    (callersOf.get(x.to) ?? callersOf.set(x.to, []).get(x.to)).push({ ...x, caller: caller.address });
  }
  ix = { fnByAddr, containing, instructionsIn, insByAddr, callsFrom, callersOf, xrefsTo, xrefsFrom };
  indexes.set(report, ix);
  return ix;
}

// Decoded immediate operands, excluding bracketed memory displacements.
export function immediates(instructions) {
  const seen = new Map();
  for (const i of instructions) {
    const text = String(i.operands ?? "").replace(/\[[^\]]*\]/g, "");
    for (const m of text.matchAll(/(?:#|\$|\b)(-?0x[0-9a-fA-F]+|-?\b\d+\b)/g)) {
      const raw = m[1];
      let v;
      try { v = BigInt(raw); } catch { continue; }
      const mag = v < 0n ? -v : v;
      if (mag < 2n) continue;
      // Register numbers such as w8/x29 are not immediates.
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      if (/[a-zA-Z]/.test(before)) continue;
      const key = (v < 0n ? "-0x" + mag.toString(16) : "0x" + v.toString(16));
      if (!seen.has(key)) seen.set(key, i.address);
    }
  }
  return [...seen].map(([value, at]) => ({ value, at }));
}

// ---------------------------------------------------------------------------
// Bounded lists. Every truncation is explicit: the caller receives the number
// omitted and a reference that retrieves the remainder.
// ---------------------------------------------------------------------------
export function bounded(items, max, ref) {
  if (items.length <= max) return items;
  return [...items.slice(0, max), { omitted: items.length - max, ...(ref ? { ref } : {}) }];
}

// Shared text is emitted once per response as a legend and referenced by code.
export class Legend {
  constructor() { this.map = new Map(); this.prefix = "L"; }
  code(text) {
    if (!this.map.has(text)) this.map.set(text, this.prefix + (this.map.size + 1));
    return this.map.get(text);
  }
  codes(texts = []) { return [...new Set(texts)].map((t) => this.code(t)); }
  toJSON() { return Object.fromEntries([...this.map].map(([t, c]) => [c, t])); }
  get size() { return this.map.size; }
}
