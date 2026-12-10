import { virtualOpcodes } from "./virtual-opcodes.mjs";

// Recover calls through lexical captures only when the cell has one known
// closure definition and no prototype can replace its value.
export function capturedCalls(functions, pending, knownClosures) {
  const layouts = new Map(),
    mutated = new Set(),
    resolved = [];
  const key = (f, r) => f + ":" + r;
  for (const f of functions) {
    const own = layouts.get(f.id) ?? [];
    // Count register assignments using range differences. Open tuples may
    // replace every register above their base.
    const captures = f.instructions.filter((i) => i.captures);
    let max = -1;
    for (const site of captures)
      for (const c of site.captures)
        if (c.kind === "register") max = Math.max(max, c.index);
    const changes = new Int32Array(max + 2),
      definitions = new Map();
    const mark = (lo, hi = lo) => {
      if (lo <= max && hi >= lo) {
        changes[lo]++;
        changes[Math.min(hi, max) + 1]--;
      }
    };
    for (const i of f.instructions) {
      if (i.descriptor) continue;
      const [a, b, c] = i.operands.map((v, k) =>
        i.constantMask & (1 << k) ? f.constants[v - 1].value : v,
      );
      const { text, kind } = virtualOpcodes.get(i.opcode);
      if (kind === "capture" || kind === "closure") {
        mark(a);
        definitions.set(a, f.children[b]);
      } else if (kind === "call") {
        const result = text.split("_")[0];
        if (result === "multi") mark(a, 65536);
        if (result === "range") mark(a, c);
        if (result === "one") mark(a);
      } else if (text === "up[B] = rA") mutated.add(own[b]?.cell);
      else if (kind === "method") mark(a, a + 1);
      else if (text === "iterator") mark(a + 2, a + 2 + c);
      else if (text === "for_start") mark(a + 3);
      else if (text === "for_step") {
        mark(a);
        mark(a + 3);
      } else if (text.startsWith("clear_registers")) mark(a, b);
      else if (text.startsWith("rA =") || kind === "test_copy") mark(a);
    }
    if (!captures.length) continue;
    for (let i = 1; i < changes.length; i++) changes[i] += changes[i - 1];
    for (const site of captures) {
      const index = site.operands[1];
      const child =
        f.children[
          site.constantMask & 2 ? f.constants[index - 1].value : index
        ];
      const cells = site.captures.map((c) =>
        c.kind === "upvalue"
          ? own[c.index]
          : {
              cell: key(f.id, c.index),
              target:
                changes[c.index] === 1 && knownClosures.get(site)?.has(c.index)
                  ? definitions.get(c.index)
                  : undefined,
            },
      );
      // Multiple instantiation sites may bind different mutable cells.
      if (layouts.has(child)) return [];
      layouts.set(child, cells);
    }
  }
  for (const site of pending) {
    const binding = layouts.get(site.from)?.[site.slot];
    if (binding?.target && !mutated.has(binding.cell))
      resolved.push({
        from: site.from,
        target: binding.target,
        pc: site.pc,
        kind: "call",
        name: binding.target,
        confidence: "static captured closure",
      });
  }
  return resolved;
}
