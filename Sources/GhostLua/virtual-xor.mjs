import { virtualOpcodes } from "./virtual-opcodes.mjs";
// Normalized operations and resolved operands, independent of constant pool layout
// and equivalent dispatcher opcode aliases. Capture descriptors retain their kind.
const bootstrap = [
  ["rA = env[B]", 0, "string"],
  ["rA = rB[C]", 0, 0, "char"],
  ["rA = env[B]", 1, "string"],
  ["rA = rB[C]", 1, 1, "byte"],
  ["rA = env[B]", 2, "string"],
  ["rA = rB[C]", 2, 2, "sub"],
  ["rA = env[B]", 3, "bit32"],
  ["not rA", 3, 10, 1],
  ["jump", 0, 10],
  ["rA = env[B]", 3, "bit"],
  ["rA = rB[C]", 4, 3, "bxor"],
  ["rA = env[B]", 5, "table"],
  ["rA = rB[C]", 5, 5, "concat"],
  ["rA = env[B]", 6, "table"],
  ["rA = rB[C]", 6, 6, "insert"],
  ["capture", 7, 0, 6],
  ["capture register", 0, 6, 0],
  ["capture register", 0, 0, 0],
  ["capture register", 0, 4, 0],
  ["capture register", 0, 1, 0],
  ["capture register", 0, 2, 0],
  ["capture register", 0, 5, 0],
  ["rA = env[B]", 8, "string"],
  ["rA = rB[C]", 8, 8, "match"],
  ["rA = env[B]", 9, "tonumber"],
  ["rA = env[B]", 10, "pcall"],
  ["capture", 11, 1, 5],
  ["capture register", 0, 7, 0],
  ["capture register", 0, 9, 0],
  ["capture register", 0, 8, 0],
  ["capture register", 0, 10, 0],
  ["capture register", 0, 11, 0],
  ["rA = rB", 12, 11, 0],
  ["return_zero", 12, 1, 0],
  ["return unpack(r, A, top)", 12, 0, 0],
  ["return", 0, 1, 0],
];
const xorLoop = [
  ["rA = {}", 2, 0, 0],
  ["rA = B", 3, 1],
  ["rA = #rB", 4, 0, 0],
  ["rA = B", 5, 1],
  ["for_start", 3, 33],
  ["rA = up[B]", 7, 0, 0],
  ["rA = rB", 8, 2, 0],
  ["rA = up[B]", 9, 1, 0],
  ["rA = up[B]", 10, 2, 0],
  ["rA = up[B]", 11, 3, 0],
  ["rA = up[B]", 12, 4, 0],
  ["rA = rB", 13, 0, 0],
  ["rA = rB", 14, 6, 0],
  ["rA = rB + C", 15, 6, 1],
  ["multi_fixed", 12, 15, 0],
  ["one_top", 11, 0, 2],
  ["rA = up[B]", 12, 3, 0],
  ["rA = up[B]", 13, 4, 0],
  ["rA = rB", 14, 1, 0],
  ["rA = #rB", 15, 1, 0],
  ["rA = rB % rC", 15, 6, 15],
  ["rA = B + rC", 15, 1, 15],
  ["rA = #rB", 16, 1, 0],
  ["rA = rB % rC", 16, 6, 16],
  ["rA = B + rC", 16, 1, 16],
  ["rA = rB + C", 16, 16, 1],
  ["multi_fixed", 13, 16, 0],
  ["multi_top", 12, 0, 0],
  ["one_top", 10, 0, 2],
  ["rA = rB % C", 10, 10, 256],
  ["multi_one", 9, 10, 0],
  ["discard_top", 7, 0, 1],
  ["for_step", 3, 5],
  ["rA = up[B]", 3, 5, 0],
  ["rA = rB", 4, 2, 0],
  ["return_fixed", 3, 4, 0],
  ["return unpack(r, A, top)", 3, 0, 0],
  ["return", 0, 1, 0],
];

function captureSites(f) {
  const sites = [],
    descriptors = new Map();
  for (const i of f.instructions) {
    if (descriptors.has(i.pc)) continue;
    const op = virtualOpcodes.get(i.opcode).kind;
    if (op !== "capture" && op !== "closure") continue;
    if (i.constantMask) return null;
    const [, child, count] = i.operands,
      cells = [];
    if (op === "capture") {
      if (!Number.isInteger(count) || count > 255) return null;
      for (let n = 0; n < count; n++) {
        const d = f.instructions[i.pc + n];
        if (!d || d.constantMask || ![20, 56, 57].includes(d.opcode))
          return null;
        const kind = d.opcode === 57 ? "register" : "upvalue";
        descriptors.set(d.pc, "capture " + kind);
        cells.push({ kind, index: d.operands[1] });
      }
    }
    sites.push({ child: f.children[child], cells });
  }
  return { sites, descriptors };
}
function matches(f, layout, pattern) {
  return (
    pattern.length === f.instructions.length &&
    pattern.every(([op, ...args], k) => {
      const i = f.instructions[k];
      if (
        (layout.descriptors.get(i.pc) ?? virtualOpcodes.get(i.opcode).text) !==
          op ||
        args.length !== i.operands.length
      )
        return false;
      return args.every(
        (arg, n) =>
          arg ===
          (i.constantMask & (1 << n)
            ? f.constants[i.operands[n] - 1].value
            : i.operands[n]),
      );
    })
  );
}

// Track aliases of bootstrap cells, including forwarding across prototypes.
// Competing capture layouts or any write to a tracked cell disable folding.
export function identifyXorBindings(functions) {
  const slots = new Map(),
    root = functions[0],
    decoder = functions.find((f) => f.id === root.children[0]);
  const layouts = new Map(functions.map((f) => [f.id, captureSites(f)]));
  if (
    !decoder ||
    [...layouts.values()].includes(null) ||
    root.parameters.length !== 0 ||
    decoder.parameters.length !== 2 ||
    !matches(root, layouts.get(root.id), bootstrap) ||
    !matches(decoder, layouts.get(decoder.id), xorLoop)
  )
    return slots;
  const origins = new Map(),
    mutable = new Set();
  for (const f of functions) {
    const own = origins.get(f.id) ?? [];
    for (const i of f.instructions)
      if ([47, 120].includes(i.opcode)) {
        const index =
          i.constantMask & 2
            ? f.constants[i.operands[1] - 1].value
            : i.operands[1];
        mutable.add(own[index]);
      }
    for (const site of layouts.get(f.id).sites) {
      const incoming = site.cells.map((cell) =>
        cell.kind === "upvalue"
          ? own[cell.index]
          : f === root
            ? cell.index
            : undefined,
      );
      const previous = origins.get(site.child);
      if (
        previous &&
        (previous.length !== incoming.length ||
          incoming.some((v, i) => v !== previous[i]))
      )
        return slots;
      origins.set(site.child, incoming);
    }
  }
  // r7 holds the decoder closure. Its six lexical inputs are captured in
  // insert, char, bxor, byte, sub, concat order by the matched bootstrap.
  if ([0, 1, 2, 4, 5, 6, 7].some((reg) => mutable.has(reg))) return slots;
  for (const [fid, originsBySlot] of origins)
    slots.set(
      fid,
      new Set(originsBySlot.flatMap((reg, k) => (reg === 7 ? [k] : []))),
    );
  return slots;
}
