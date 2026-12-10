const modelTypes = new Set(["i32", "i64", "f32", "f64"]);

/** Recover typed scalar operations and fall-through conditional arms. */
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
  let exited = false;
  for (const instruction of fn.instructions) {
    const { address, offset, mnemonic, operands } = instruction;
    const line = (text, depth = frames.length) =>
      lines.push({
        address, offset, operation: mnemonic,
        text: "  ".repeat(depth) + text,
      });
    const push = (type, rhs) => {
      const name = "v" + temporary++;
      stack.push({ type, name });
      line(name + " = " + rhs);
    };
    const validInputs = (types) => {
      const start = stack.length - types.length;
      return (
        start >= 0 && types.every((type, i) => stack[start + i].type === type)
      );
    };
    if (exited) {
      if (mnemonic !== "end") return empty;
      continue;
    }
    if (mnemonic === "if") {
      const [block] = operands;
      if (!validInputs(["i32"]) || (!block.empty && !modelTypes.has(block.result)))
        return empty;
      const condition = stack.pop();
      line("if (" + condition.name + " != 0) {");
      const result = block.empty ? null : { type: block.result, name: "v" + temporary++ };
      frames.push({ outer: stack, result, hasElse: false });
      // Inline block types have no parameters. Neither arm can pop outer operands.
      stack = [];
      structured = true;
    } else if (mnemonic === "else" || (mnemonic === "end" && frames.length)) {
      const frame = frames.at(-1);
      if (frame.result) {
        if (stack.length !== 1 || stack[0].type !== frame.result.type) return empty;
        line(frame.result.name + " = " + stack[0].name);
      } else if (stack.length) return empty;

      if (mnemonic === "else") {
        line("} else {", frames.length - 1);
        frame.hasElse = true;
        stack = [];
      } else {
        frames.pop();
        stack = frame.outer;
        if (frame.result) {
          if (!frame.hasElse) return empty;
          stack.push(frame.result);
        }
        line("}");
      }
    } else if (mnemonic === "end" || mnemonic === "return") {
      if (frames.length) return empty;
      if (
        !validInputs(signature.results) ||
        (mnemonic === "end" && stack.length !== signature.results.length)
      )
        return empty;
      // An explicit return discards values beneath its result tuple.
      const results = stack.slice(stack.length - signature.results.length);
      line(
        "return" +
          (results.length ? " " + results.map((slot) => slot.name).join(", ") : ""),
      );
      exited = true;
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
  return exited ? { status: structured ? "structured" : "straight-line", lines } : empty;
}
