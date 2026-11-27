const modelTypes = new Set(["i32", "i64", "f32", "f64"]);

/** Straight-line stack reconstruction. This models operand relationships,
 * preserving signedness and trap behavior in the opcode names. */
export function liftStraightLine(fn) {
  const signature = fn.signature;
  const locals = [...signature.params];
  for (const group of fn.locals)
    for (let n = 0; n < group.count; n++) locals.push(group.type);
  const empty = { status: "unavailable", lines: [] };
  if ([...locals, ...signature.results].some((type) => !modelTypes.has(type)))
    return empty;

  const stack = [];
  const lines = [];
  let temporary = 0;
  let exited = false;
  for (const instruction of fn.instructions) {
    const { address, offset, mnemonic, operands } = instruction;
    const line = (text) =>
      lines.push({ address, offset, operation: mnemonic, text });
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
    if (mnemonic === "end" || mnemonic === "return") {
      if (exited) {
        if (mnemonic !== "end") return empty;
        continue;
      }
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
    } else if (exited) return empty;
    else if (mnemonic === "nop") continue;
    else if (mnemonic === "local.get")
      push(locals[operands[0]], "local[" + operands[0] + "]");
    else if (mnemonic === "local.set" || mnemonic === "local.tee") {
      if (!validInputs([locals[operands[0]]])) return empty;
      line("local[" + operands[0] + "] = " + stack.at(-1).name);
      if (mnemonic === "local.set") stack.pop();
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
  return exited ? { status: "straight-line", lines } : empty;
}
