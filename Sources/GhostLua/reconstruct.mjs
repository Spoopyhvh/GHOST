// Render closed, linear prototype behavior. Keep every effect at its instruction.
const binary = new Map(
  Object.entries({
    add: "+",
    sub: "-",
    mul: "*",
    div: "/",
    idiv: "//",
    mod: "%",
    pow: "^",
    band: "&",
    bor: "|",
    bxor: "~",
    shl: "<<",
    shr: ">>",
  }),
);
const keywords = new Set(
  "and break do else elseif end false for function goto if in local nil not or repeat return then true until while arg".split(
    " ",
  ),
);

function globalName(c) {
  if (c?.type !== "string" || c.bytesHex.length > 160)
    decline("dynamic environment key");
  const text = Buffer.from(c.bytesHex, "hex").toString("latin1");
  if (
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(text) ||
    keywords.has(text) ||
    /^(?:arg|cell|index|merge|v)[0-9]/.test(text)
  )
    decline("global name outside lexical rendering model");
  return text;
}
class Decline extends Error {}
const decline = (reason) => {
  throw new Decline(reason);
};

function literal(c) {
  if (c?.type === "nil") return "nil";
  if (c?.type === "boolean") return String(c.value);
  if (
    c?.type === "integer" &&
    /^-?\d+$/.test(c.value) &&
    BigInt(c.value) !== -(1n << 63n)
  )
    return String(c.value);
  if (c?.type === "number" && Number.isFinite(c.value)) {
    const s = String(c.value);
    return /[.e]/i.test(s) ? s : s + ".0";
  }
  if (c?.type === "string" && c.bytesHex.length <= 4096) {
    return (
      '"' +
      Array.from(Buffer.from(c.bytesHex, "hex"), (b) =>
        b >= 32 && b <= 126 && b !== 34 && b !== 92
          ? String.fromCharCode(b)
          : "\\" + String(b).padStart(3, "0"),
      ).join("") +
      '"'
    );
  }
  decline("constant outside exact source literal model");
}

export function reconstruct(
  fn,
  version,
  budget,
  functions,
  boundCells = [],
  depth = 0,
) {
  const lines = [];
  let site = null;
  try {
    if (
      fn.instructions.length > 256 ||
      fn.maxStack > 120 ||
      fn.parameters > fn.maxStack
    )
      decline("source rendering budget");
    if (fn.instructions.some((i) => i.invalid))
      decline("invalid instruction evidence");
    if (depth > 8) decline("closure nesting budget");
    const captured = new Set();
    let localCount = fn.parameters;
    const values = new Map();
    const names = Array.from(
      { length: fn.parameters },
      (_, n) => "arg" + (n + 1),
    );
    const constants = new Map(fn.constants.map((c) => [c.id, c]));
    for (let n = 0; n < fn.parameters; n++)
      values.set(n, { name: names[n], definitions: [] });
    const frame = (o) => {
      const count = o.kind === "register" ? 1 : o.count;
      if (
        !["register", "register-range"].includes(o.kind) ||
        !Number.isInteger(count) ||
        count < 1 ||
        o.index < 0 ||
        o.index + count > fn.maxStack
      )
        decline("invalid register range");
      return Array.from({ length: count }, (_, n) => o.index + n);
    };
    let pending = null,
      loop = null,
      done = false,
      size = 0;
    function enterRegion(i, start, end, base) {
      const pc = i.pc;
      const carried = new Map();
      for (const body of fn.instructions.slice(start, end)) {
        if (body.fallbackOf !== undefined) continue;
        if (
          !body.ir ||
          [
            "closure",
            "return",
            "tail-call",
            "test-and-skip",
            "compare-and-skip",
          ].includes(body.ir.operation)
        )
          decline("unresolved control-flow region");
        for (const output of body.ir.outputs) {
          for (const reg of frame(output)) {
            if (base !== null && reg >= base && reg <= base + 3)
              decline("write to numeric loop controls");
            if (values.has(reg)) carried.set(reg, "merge" + pc + "v" + reg);
          }
        }
      }
      const before = new Map(values);
      for (const [reg, label] of carried) {
        lines.push({
          pc,
          offset: i.offset,
          pcs: [pc],
          definitions: values.get(reg).definitions,
          text: "  local " + label + " = " + values.get(reg).name,
        });
        values.set(reg, { name: label, definitions: [pc] });
      }
      localCount += carried.size + (base === null ? 0 : 4);
      if (localCount > 150) decline("source local budget");
      return { end, base, carried, before };
    }
    for (let pc = 0; pc < fn.instructions.length && !done; pc++) {
      const i = (site = fn.instructions[pc]),
        ir = i.ir;
      if (loop && pc === loop.end) {
        if (pending) decline("open tuple at loop latch");
        if (loop.carried.size) {
          const final = [...loop.carried.keys()].map((reg) => values.get(reg));
          lines.push({
            pc,
            offset: i.offset,
            pcs: [pc],
            definitions: final.flatMap((v) => v.definitions),
            text:
              "    " +
              [...loop.carried.values()].join(", ") +
              " = " +
              final.map((v) => v.name).join(", "),
          });
        }
        lines.push({ pc, offset: i.offset, pcs: [pc], text: "  end" });
        values.clear();
        for (const [reg, value] of loop.before) {
          if (loop.base !== null && reg >= loop.base && reg <= loop.base + 3)
            continue;
          values.set(
            reg,
            loop.carried.has(reg)
              ? { name: loop.carried.get(reg), definitions: [pc] }
              : value,
          );
        }
        const consumesLatch = loop.base !== null;
        loop = null;
        if (consumesLatch) continue;
      }
      if (i.numericLoop) {
        if (loop || pending) decline("nested loop or open tuple at loop entry");
        const n = i.numericLoop,
          base = n.initialRegister;
        const bounds = [base, base + 1, base + 2].map((k) => values.get(k));
        if (bounds.some((v) => !v)) decline("unknown loop bounds");
        if ([base, base + 1, base + 2, base + 3].some((k) => captured.has(k)))
          decline("loop mutates a captured control slot");
        loop = enterRegion(i, n.bodyPc, n.latchPc, base);
        const iterator = "index" + pc;
        lines.push({
          pc,
          offset: i.offset,
          pcs: [pc, n.latchPc],
          definitions: bounds.flatMap((v) => v.definitions),
          text:
            "  for " +
            iterator +
            " = " +
            bounds.map((v) => v.name).join(", ") +
            " do",
        });
        for (let reg = base; reg < base + 3; reg++) values.delete(reg);
        values.set(base + 3, { name: iterator, definitions: [pc] });
        continue;
      }
      if (i.auxiliary || i.semantics !== "modeled" || !ir)
        decline("unresolved " + i.opcode);
      const origins = [pc],
        dependencies = new Set();
      const input = (o) => {
        if (o.kind === "register" || o.kind === "register-range")
          return frame(o).map((n) => {
            const value = values.get(n);
            if (!value) decline("read before a proven definition");
            for (const id of value.definitions) dependencies.add(id);
            return value.name;
          });
        if (o.kind === "immediate")
          return [Number(o.value) < 0 ? "(" + o.value + ")" : String(o.value)];
        if (o.kind === "constant") {
          const token = literal(
            constants.get(
              ({ gc: "gc", numeric: "num" }[o.pool] ?? "k") + o.index,
            ),
          );
          return [token.startsWith("-") ? "(" + token + ")" : token];
        }
        if (
          o.kind === "open-range" &&
          pending?.pc === o.producerPc &&
          pending.pc + 1 === pc &&
          pending.index === o.index &&
          ir.inputs.at(-1) === o
        ) {
          const tuple = pending;
          pending = null;
          origins.unshift(...tuple.origins);
          return [tuple.text];
        }
        if (o.kind === "upvalue" && boundCells[o.index])
          return [boundCells[o.index]];
        decline("unresolved " + o.kind);
      };
      const soleOpenCall =
        pending?.call && ir.operation === "return" && ir.inputs.length === 1;
      if (soleOpenCall) decline("ordinary open call would become a tail call");
      const global = ir.inputs[0]?.kind === "environment";
      const key = ir.inputs[1];
      const identifier = global
        ? globalName(
            constants.get((key?.pool === "gc" ? "gc" : "k") + key?.index),
          )
        : null;
      const args =
        ir.operation === "closure"
          ? []
          : (global ? ir.inputs.slice(2) : ir.inputs).flatMap(input);
      if (pending) decline("open tuple crosses an intervening operation");
      const op = ir.operation;
      const call = () => args[0] + "(" + args.slice(1).join(", ") + ")";
      let rhs, statement;
      if (op === "return" || op === "tail-call") {
        statement =
          "return" +
          (op === "tail-call"
            ? " " + call()
            : args.length
              ? " " + args.join(", ")
              : "");
        done = true;
      } else if (["test-and-skip", "compare-and-skip"].includes(op)) {
        if (
          (i.opcode === "TEST" && version !== "5.4" && i.fields.c > 1) ||
          (op === "compare-and-skip" && version !== "5.4" && i.fields.a > 1)
        )
          decline("noncanonical condition flag");
        const condition =
          op === "test-and-skip"
            ? args[0]
            : "(" +
              args[0] +
              " " +
              { eq: "==", lt: "<", le: "<=" }[ir.relation] +
              " " +
              args[1] +
              ")";
        const jump = fn.instructions[pc + 1];
        if (jump?.opcode !== "JMP" || jump.ir || jump.successors.length !== 1)
          decline("conditional requires structured regions");
        const arms = [
          fn.instructions[jump.successors[0].target],
          fn.instructions[pc + 2],
        ];
        if (
          !arms.every(
            (arm) =>
              arm?.ir?.operation === "return" &&
              arm.semantics === "modeled" &&
              !arm.ir.resultMode &&
              arm.ir.inputs.every((o) => o.kind.startsWith("register")),
          )
        ) {
          const end = jump.successors[0].target;
          if (loop || end <= pc + 2 || end >= fn.instructions.length)
            decline("nonlinear conditional continuation");
          loop = enterRegion(i, pc + 2, end, null);
          lines.push({
            pc,
            offset: i.offset,
            pcs: [pc, jump.pc],
            definitions: [...dependencies],
            text: "  if " + (ir.accept ? "not " : "") + condition + " then",
          });
          pc++;
          continue;
        }
        const returned = arms.map((arm) =>
          ("return " + arm.ir.inputs.flatMap(input).join(", ")).trimEnd(),
        );
        statement =
          "if " +
          (ir.accept ? "" : "not ") +
          condition +
          " then " +
          returned[0] +
          " else " +
          returned[1] +
          " end";
        origins.push(jump.pc, ...arms.map((arm) => arm.pc));
        done = true;
      } else if (op === "prepare-varargs" && pc === 0 && fn.variadic) {
        // The reconstructed variadic signature performs frame preparation.
      } else if (
        op === "read-open-varargs" ||
        (op === "call" && ir.resultMode === "all")
      ) {
        if (op === "read-open-varargs" && !fn.variadic)
          decline("variadic frame absent");
        pending = {
          pc,
          index: ir.outputs[0].index,
          origins,
          call: op === "call",
          text: op === "call" ? call() : "...",
        };
      } else if (op === "call") {
        if (ir.resultCount === 0) statement = call();
        else rhs = call();
      } else if (op === "read-varargs" && fn.variadic) {
        if (ir.count) rhs = "...";
      } else if (op === "closure") {
        const child = functions.get(ir.inputs[0]?.id);
        const captures = ir.captures;
        if (
          !child ||
          child.parent !== fn.id ||
          !captures ||
          captures.length !== child.upvalues.length
        )
          decline("unvalidated closure descriptors");
        const bindings = [],
          labels = [];
        for (const [index, capture] of captures.entries()) {
          if (capture.index !== index) decline("noncanonical capture order");
          bindings.push(...input(capture.source));
          labels.push("cell" + index);
          if (capture.source.kind === "register")
            captured.add(capture.source.index);
        }
        const nested = reconstruct(
          child,
          version,
          budget,
          functions,
          labels,
          depth + 1,
        );
        if (nested.status !== "reconstructed")
          decline("nested prototype " + child.id + ": " + nested.reason);
        const expression = nested.lines.map((line) => line.text).join("\n");
        rhs = labels.length
          ? "(function(" +
            labels.join(", ") +
            ") return " +
            expression +
            " end)(" +
            bindings.join(", ") +
            ")"
          : expression;
      } else if (
        op === "close-upvalues" &&
        !fn.frameEffects?.mayRunCloseMetamethod
      ) {
        // All admitted captures are immutable; retain the write guard through exit.
      } else if (op === "read-upvalue") rhs = args[0];
      else if (binary.has(op))
        rhs = args[0] + " " + binary.get(op) + " " + args[1];
      else if (op === "index")
        rhs = global ? identifier : args[0] + "[" + args[1] + "]";
      else if (op === "set-index")
        statement = global
          ? identifier + " = " + args[0]
          : args[0] + "[" + args[1] + "] = " + args[2];
      else if (op === "new-table") rhs = "{}";
      else if (op === "nil") rhs = "nil";
      else if (op === "float") rhs = String(ir.inputs[0].value) + ".0";
      else if (["copy", "integer", "boolean", "constant"].includes(op))
        rhs = args[0];
      else decline("unsupported source operation " + op);
      if (rhs !== undefined) {
        const outputs = ir.outputs.flatMap(frame);
        if (outputs.some((n) => captured.has(n)))
          decline("write to a captured slot");
        if (op === "copy" && outputs.length === 1) {
          values.set(outputs[0], {
            name: rhs,
            definitions: [...dependencies, pc],
          });
        } else {
          localCount += outputs.length;
          if (localCount > 150) decline("source local budget");
          const labels = outputs.map(
            (n, k) => "v" + i.pc + (outputs.length > 1 ? "_" + (k + 1) : ""),
          );
          outputs.forEach((n, k) =>
            values.set(n, { name: labels[k], definitions: [pc] }),
          );
          statement = "local " + labels.join(", ") + " = " + rhs;
        }
      }
      if (!done) {
        if (version === "5.1" && op === "closure") {
          const end = pc + ir.captures.length + 1;
          if (i.successors.length !== 1 || i.successors[0].target !== end)
            decline("invalid capture continuation");
          while (pc + 1 < end) origins.push(++pc);
        } else if (
          ir.fallbackPc === pc + 1 &&
          fn.instructions[pc + 1]?.fallbackOf === pc
        )
          origins.push(++pc);
        else if (
          i.opcode === "NEWTABLE" &&
          version === "5.4" &&
          fn.instructions[pc + 1]?.auxiliary
        )
          origins.push(++pc);
        else if (i.successors.length !== 1 || i.successors[0].target !== pc + 1)
          decline("nonlinear control flow");
      }
      if (statement) {
        size += statement.length;
        if (size > 16384 || size > budget.remaining)
          decline("source text budget");
        lines.push({
          text: (loop ? "    " : "  ") + statement,
          pc: i.pc,
          offset: i.offset,
          pcs: origins,
          definitions: [...dependencies],
          ...(op === "closure" ? { prototype: ir.inputs[0].id } : {}),
        });
      }
    }
    if (!done) decline("no supported terminal return");
    const params = fn.variadic ? [...names, "..."] : names;
    lines.unshift({ text: "function(" + params.join(", ") + ")" });
    lines.push({ text: "end" });
    const total = lines.reduce((n, l) => n + l.text.length + 1, 0);
    if (total > budget.remaining) decline("chunk source text budget");
    budget.remaining -= total;
    return {
      status: "reconstructed",
      model: "same-dialect ordinary execution",
      names: "synthetic",
      lines,
    };
  } catch (error) {
    if (!(error instanceof Decline)) throw error;
    return {
      status: "declined",
      reason: error.message,
      pc: site?.pc ?? null,
      lines: [],
    };
  }
}
