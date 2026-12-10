const binary = new Map(Object.entries({
  iadd: "+", isub: "-", imul: "*", idiv: "/", irem: "%",
  ishl: "<<", ishr: ">>", iushr: ">>>", iand: "&", ior: "|", ixor: "^",
}));
const casts = new Map([["i2b", "byte"], ["i2c", "char"], ["i2s", "short"]]);
const unavailable = reason => ({ status: "unavailable", reason, lines: [] });

export function liftIntegerMethod(method, code, pool) {
  if (!code) return unavailable("This method has no bytecode body.");
  if (code.exceptions.length) return unavailable("This method contains an exception handler.");
  if (method.name.startsWith("<") || (method.accessFlags & 0x20))
    return unavailable("Class initialization, constructors and synchronized methods are outside integer lifting.");
  const { parameters, returnType } = method.signature;
  if (returnType !== "I" && returnType !== "V")
    return unavailable("Integer lifting supports int and void return types.");

  const locals = new Map(), stack = [], lines = [];
  let slot = method.accessFlags & 8 ? 0 : 1;
  parameters.forEach((type, index) => {
    if (type === "I") locals.set(slot, "arg" + index);
    slot += type === "J" || type === "D" ? 2 : 1;
  });

  function emit(row, text) {
    lines.push({ offset: row.offset, address: row.address, fileOffset: row.fileOffset,
      operation: row.mnemonic, text });
  }
  // Materialize each operation at its bytecode location. A saved operand then survives
  // local reassignment, and division still takes place even when its result is popped.
  function compute(row, expression) {
    const name = "v" + lines.length;
    emit(row, "int " + name + " = " + expression + ";");
    return name;
  }

  for (const row of code.instructions) {
    const op = row.mnemonic;
    const [operand, increment] = row.operands;
    const fail = message => unavailable(message + " at " + row.address + " (" + op + ").");
    if (op === "nop") continue;
    if (op === "iconst_m1") stack.push("-1");
    else if (/^iconst_[0-5]$/.test(op)) stack.push(op.at(-1));
    else if (op === "bipush" || op === "sipush") stack.push(String(operand));
    else if (op === "ldc" || op === "ldc_w") {
      const literal = pool[row.constantIndex];
      if (literal?.tag !== 3) return fail("Expected an integer constant");
      stack.push(String(literal.value));
    } else if (/^iload(?:_[0-3w])?$/.test(op)) {
      if (!locals.has(operand)) return fail("Expected an initialized integer local");
      stack.push(locals.get(operand));
    } else if (/^istore(?:_[0-3w])?$/.test(op)) {
      if (!stack.length) return fail("Expected an integer operand");
      locals.set(operand, stack.pop());
    } else if (op === "iinc" || op === "iinc_w") {
      if (!locals.has(operand)) return fail("Expected an initialized integer local");
      const change = increment < 0 ? " - " + -increment : " + " + increment;
      locals.set(operand, compute(row, locals.get(operand) + change));
    } else if (binary.has(op)) {
      if (stack.length < 2) return fail("Expected two integer operands");
      const right = stack.pop(), left = stack.pop();
      stack.push(compute(row, left + " " + binary.get(op) + " " + right));
    } else if (op === "ineg" || casts.has(op)) {
      if (!stack.length) return fail("Expected an integer operand");
      const value = stack.pop();
      stack.push(compute(row, op === "ineg" ? "-(" + value + ")" : "(" + casts.get(op) + ") " + value));
    } else if (op === "dup" || op === "pop") {
      if (!stack.length) return fail("Expected an integer operand");
      if (op === "dup") stack.push(stack.at(-1));
      else stack.pop();
    } else if (op === "ireturn" || op === "return") {
      if (row !== code.instructions.at(-1)) return fail("Expected one final return");
      const hasResult = op === "ireturn";
      if (hasResult !== (returnType === "I") || stack.length !== Number(hasResult))
        return fail("Return does not match the modeled stack and method descriptor");
      emit(row, hasResult ? "return " + stack.pop() + ";" : "return;");
      return { status: "straight-line", lines };
    } else {
      return fail("Unsupported instruction");
    }
    if (stack.length > code.maxStack) return fail("Operand stack exceeds max_stack");
  }
  return unavailable("This method has no final return.");
}
