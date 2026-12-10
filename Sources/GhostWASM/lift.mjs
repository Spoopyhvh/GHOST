const modelTypes = new Set(["i32", "i64", "f32", "f64"]);

/** Recover scalar operations and branches with statically known label depths. */
export function liftFunction(fn) {
  const signature = fn.signature;
  const locals = [...signature.params];
  for (const group of fn.locals)
    for (let n = 0; n < group.count; n++) locals.push(group.type);
  const empty = { status: "unavailable", lines: [] };
  if ([...locals, ...signature.results].some((type) => !modelTypes.has(type)))
    return empty;

  let stack = [];
  const frames = [];
  let structured = false;
  const lines = [];
  let temporary = 0;
  // Wasm's polymorphic stack ends at the current arm. At the next enclosing
  // end, its declared result is checked even if no runtime path gets there.
  let terminated = false;
  function validInputs(types) {
    const start = stack.length - types.length;
    return start >= 0 && types.every((type, i) => stack[start + i].type === type);
  }
  function returnText() {
    const start = stack.length - signature.results.length;
    const values = stack.slice(start).map(slot => slot.name);
    return values.length ? "return " + values.join(", ") : "return";
  }
  function targetTypes(target) {
    if (!target) return signature.results;
    return target.kind !== "loop" && target.result ? [target.result.type] : [];
  }
  function renderTransfer(target, line, depth) {
    if (!target) {
      line(returnText(), depth);
      return;
    }
    if (!target.label) {
      target.label = "L" + target.header.offset;
      target.header.text = target.header.text.replace(/^( *)/, "$1" + target.label + ": ");
    }
    if (target.kind === "loop") {
      line("continue " + target.label, depth);
    } else {
      if (target.result) line(target.result.name + " = " + stack.at(-1).name, depth);
      line("break " + target.label, depth);
    }
  }
  for (const instruction of fn.instructions) {
    const { address, offset, mnemonic, operands } = instruction;
    const reachable = fn.cfg.nodes[instruction.index].reachable;
    const line = (text, depth = frames.length) => {
      const row = { address, offset, operation: mnemonic, text: "  ".repeat(depth) + text };
      lines.push(row);
      return row;
    };
    const push = (type, rhs) => {
      const name = "v" + temporary++;
      stack.push({ type, name });
      line(name + " = " + rhs);
    };
    if (mnemonic === "else" || (mnemonic === "end" && frames.length)) {
      const frame = frames.at(-1);
      if (!terminated) {
        const results = frame.result ? [frame.result.type] : [];
        if (stack.length !== results.length || !validInputs(results)) return empty;
        if (reachable && frame.result) line(frame.result.name + " = " + stack[0].name);
      }
      terminated = false;
      if (mnemonic === "else") {
        line("} else {", frames.length - 1);
        frame.hasElse = true;
        stack = [];
      } else {
        if (frame.kind === "if" && frame.result && !frame.hasElse) return empty;
        // A Wasm loop repeats only on a branch to its header.
        if (frame.kind === "loop" && reachable) line("break");
        frames.pop();
        stack = frame.outer;
        if (frame.result) stack.push(frame.result);
        line("}");
      }
    } else if (mnemonic === "end") {
      if (!terminated && (stack.length !== signature.results.length || !validInputs(signature.results)))
        return empty;
      if (reachable) line(returnText());
      return { status: structured ? "structured" : "straight-line", lines };
    } else if (mnemonic === "unreachable") {
      if (reachable) line("trap()");
      stack = [];
      terminated = true;
    } else if (!reachable || terminated) {
      // Only reconstruct dead tails whose stack behavior is known here.
      if (mnemonic !== "nop") return empty;
    } else if (["block", "loop", "if"].includes(mnemonic)) {
      const [block] = operands;
      if (!block.empty && !modelTypes.has(block.result)) return empty;
      let headerText = mnemonic === "loop" ? "while (true) {" : "{";
      if (mnemonic === "if") {
        if (!validInputs(["i32"])) return empty;
        headerText = "if (" + stack.pop().name + " != 0) {";
      }
      const header = line(headerText);
      const result = block.empty ? null : { type: block.result, name: "v" + temporary++ };
      frames.push({ kind: mnemonic, outer: stack, result, header, label: null, hasElse: false });
      stack = [];
      structured = true;
    } else if (mnemonic === "br" || mnemonic === "br_if" || mnemonic === "return") {
      const conditional = mnemonic === "br_if";
      if (conditional && !validInputs(["i32"])) return empty;
      const condition = conditional ? stack.pop() : null;
      // The decoder checks label depths. Depth equal to the number of open
      // frames names the function itself, whose label accepts its return tuple.
      const target = mnemonic === "return" ? null : frames.at(-1 - operands[0]);
      if (!validInputs(targetTypes(target))) return empty;
      if (conditional) line("if (" + condition.name + " != 0) {");
      renderTransfer(target, line, frames.length + (conditional ? 1 : 0));
      if (conditional) line("}");
      else {
        terminated = true;
        stack = [];
      }
      if (mnemonic !== "return") structured = true;
    } else if (mnemonic === "br_table") {
      if (!validInputs(["i32"])) return empty;
      const selector = stack.pop().name;
      const [depths, defaultDepth] = operands;
      const groups = new Map();
      depths.forEach((depth, arm) => {
        if (!groups.has(depth)) groups.set(depth, []);
        groups.get(depth).push(arm);
      });
      const defaultArms = groups.get(defaultDepth) ?? [];
      groups.delete(defaultDepth);
      groups.set(defaultDepth, defaultArms);

      const types = targetTypes(frames.at(-1 - defaultDepth));
      if (!validInputs(types)) return empty;
      for (const depth of groups.keys()) {
        const armTypes = targetTypes(frames.at(-1 - depth));
        if (armTypes.length !== types.length || armTypes.some((type, i) => type !== types[i]))
          return empty;
      }

      line("switch (" + selector + " >>> 0) {");
      for (const [depth, arms] of groups) {
        for (const arm of arms) line("case " + arm + ":", frames.length + 1);
        if (depth === defaultDepth) line("default:", frames.length + 1);
        renderTransfer(frames.at(-1 - depth), line, frames.length + 2);
      }
      line("}");
      terminated = true;
      stack = [];
      structured = true;
    } else if (mnemonic === "nop") continue;
    else if (mnemonic === "local.get")
      push(locals[operands[0]], "local[" + operands[0] + "]");
    else if (mnemonic === "local.set" || mnemonic === "local.tee") {
      if (!validInputs([locals[operands[0]]])) return empty;
      line("local[" + operands[0] + "] = " + stack.at(-1).name);
      if (mnemonic === "local.set") stack.pop();
    } else if (mnemonic === "select" || mnemonic === "select_typed") {
      const type = stack.at(-3)?.type;
      if (!type || !validInputs([type, type, "i32"])) return empty;
      if (mnemonic === "select_typed" && (operands[0].length !== 1 || operands[0][0] !== type))
        return empty;
      const [ifTrue, ifFalse, condition] = stack.splice(-3);
      push(type, "(" + condition.name + " != 0) ? " + ifTrue.name + " : " + ifFalse.name);
    } else if (mnemonic === "drop") {
      if (!stack.length) return empty;
      line("drop " + stack.pop().name);
    } else if (
      instruction.stack &&
      !mnemonic.includes(".load") &&
      !mnemonic.includes(".store")
    ) {
      const { inputs, outputs } = instruction.stack;
      if (!validInputs(inputs) || outputs.length !== 1) return empty;
      const args = inputs.length
        ? stack.splice(-inputs.length).map((slot) => slot.name)
        : operands;
      push(outputs[0], mnemonic + "(" + args.join(", ") + ")");
    } else return empty;
  }
  return empty;
}
