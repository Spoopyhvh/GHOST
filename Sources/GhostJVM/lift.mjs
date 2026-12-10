const binary = new Map(Object.entries({
  iadd: "+", isub: "-", imul: "*", idiv: "/", irem: "%",
  ishl: "<<", ishr: ">>", iushr: ">>>", iand: "&", ior: "|", ixor: "^",
}));
const casts = new Map([["i2b", "byte"], ["i2c", "char"], ["i2s", "short"]]);
const unavailable = reason => ({ status: "unavailable", reason, lines: [] });

// Use the fall-through comparison so Java statements stay in bytecode order.
const fallthrough = new Map(Object.entries({
  eq: "!=", ne: "==", lt: ">=", ge: "<", gt: "<=", le: ">",
}));
const condition = /^if(_icmp)?(eq|ne|lt|ge|gt|le)$/;
const isJump = row => row.mnemonic === "goto" || row.mnemonic === "goto_w";
const isReturn = row => row.mnemonic === "ireturn" || row.mnemonic === "return";
class LiftFailure extends Error {}
function fail(row, message) {
  throw new LiftFailure(message + " at " + row.address + " (" + row.mnemonic + ").");
}
function emit(lines, row, text) {
  lines.push({ offset: row.offset, address: row.address, fileOffset: row.fileOffset,
    operation: row.mnemonic, text });
}

export function liftIntegerMethod(method, code, pool) {
  if (!code) return unavailable("This method has no bytecode body.");
  if (code.exceptions.length) return unavailable("This method contains an exception handler.");
  if (method.name.startsWith("<") || (method.accessFlags & 0x20))
    return unavailable("Class initialization, constructors and synchronized methods are outside integer lifting.");
  const { parameters, returnType } = method.signature;
  if (returnType !== "I" && returnType !== "V")
    return unavailable("Integer lifting supports int and void return types.");

  const frame = { locals: new Map(), stack: [] }, lines = [];
  let slot = method.accessFlags & 8 ? 0 : 1;
  parameters.forEach((type, index) => {
    if (type === "I") frame.locals.set(slot, "arg" + index);
    slot += type === "J" || type === "D" ? 2 : 1;
  });

  const rows = code.instructions;
  let nextTemp = 0;
  // Materialize operations where they execute, even when their result is discarded.
  function walk(start, end, { stack, locals }, output, finalReturn = false) {
    function compute(row, expression) {
      const name = "v" + nextTemp++;
      emit(output, row, "int " + name + " = " + expression + ";");
      return name;
    }
    for (let i = start; i < end; i++) {
      const row = rows[i], op = row.mnemonic;
      const [operand, increment] = row.operands;
      if (op === "nop") continue;
      if (op === "iconst_m1") stack.push("-1");
      else if (/^iconst_[0-5]$/.test(op)) stack.push(op.at(-1));
      else if (op === "bipush" || op === "sipush") stack.push(String(operand));
      else if (op === "ldc" || op === "ldc_w") {
        const literal = pool[row.constantIndex];
        if (literal?.tag !== 3) fail(row, "Expected an integer constant");
        stack.push(String(literal.value));
      } else if (/^iload(?:_[0-3w])?$/.test(op)) {
        if (!locals.has(operand)) fail(row, "Expected an initialized integer local");
        stack.push(locals.get(operand));
      } else if (/^istore(?:_[0-3w])?$/.test(op)) {
        if (!stack.length) fail(row, "Expected an integer operand");
        locals.set(operand, stack.pop());
      } else if (op === "iinc" || op === "iinc_w") {
        if (!locals.has(operand)) fail(row, "Expected an initialized integer local");
        const change = increment < 0 ? " - " + -increment : " + " + increment;
        locals.set(operand, compute(row, locals.get(operand) + change));
      } else if (binary.has(op)) {
        if (stack.length < 2) fail(row, "Expected two integer operands");
        const right = stack.pop(), left = stack.pop();
        stack.push(compute(row, left + " " + binary.get(op) + " " + right));
      } else if (op === "ineg" || casts.has(op)) {
        if (!stack.length) fail(row, "Expected an integer operand");
        const value = stack.pop();
        stack.push(compute(row, op === "ineg" ? "-(" + value + ")" : "(" + casts.get(op) + ") " + value));
      } else if (op === "dup" || op === "pop") {
        if (!stack.length) fail(row, "Expected an integer operand");
        if (op === "dup") stack.push(stack.at(-1));
        else stack.pop();
      } else if (op === "ireturn" || op === "return") {
        if (!finalReturn || i !== end - 1) fail(row, "Expected one final return");
        const hasResult = op === "ireturn";
        if (hasResult !== (returnType === "I") || stack.length !== Number(hasResult))
          fail(row, "Return does not match the modeled stack and method descriptor");
        emit(output, row, hasResult ? "return " + stack.pop() + ";" : "return;");
        return;
      } else {
        fail(row, "Unsupported instruction");
      }
      if (stack.length > code.maxStack) fail(row, "Operand stack exceeds max_stack");
    }
    if (finalReturn) throw new LiftFailure("This method has no final return.");
  }

  try {
    const branch = rows.findIndex(row => condition.test(row.mnemonic));
    if (branch < 0) {
      walk(0, rows.length, frame, lines, true);
      return { status: "straight-line", lines };
    }
    walk(0, branch, frame, lines);
    const test = rows[branch];
    const [, pair, comparison] = condition.exec(test.mnemonic);
    if (frame.stack.length < (pair ? 2 : 1)) fail(test, "Missing integer comparison operands");
    const right = pair ? frame.stack.pop() : "0";
    const predicate = frame.stack.pop() + " " + fallthrough.get(comparison) + " " + right;

    function forwardTarget(row, index) {
      const target = rows.findIndex(candidate => candidate.offset === row.targets?.[0]?.target);
      if (target <= index) fail(row, "Expected a forward branch target");
      return target;
    }
    const target = forwardTarget(test, branch);
    const edge = rows[target - 1];
    const thenFrame = { locals: new Map(frame.locals), stack: frame.stack.slice() };
    const thenLines = [], elseLines = [];
    let join = target;
    if (isReturn(edge)) {
      walk(branch + 1, target, thenFrame, thenLines, true);
      walk(target, rows.length, frame, elseLines, true);
      join = rows.length;
    } else {
      const jumpsToJoin = isJump(edge);
      walk(branch + 1, jumpsToJoin ? target - 1 : target, thenFrame, thenLines);
      if (jumpsToJoin) {
        join = forwardTarget(edge, target - 1);
        walk(target, join, frame, elseLines);
      }
      if (thenFrame.stack.length !== frame.stack.length)
        fail(rows[join], "Different operand stack heights at the branch join");

      // A value defined inside an arm needs a Java variable visible at the join.
      // Distinct temporaries have method-wide unique names, so equal names are
      // always incoming values. Both predecessors must initialize a merged local.
      const elseEdge = join === target ? test : rows[join - 1];
      let nextMerge = 0;
      function merge(left, right) {
        if (left === right) return right;
        const name = "merged" + nextMerge++;
        emit(lines, test, "int " + name + ";");
        emit(thenLines, edge, name + " = " + left + ";");
        emit(elseLines, elseEdge, name + " = " + right + ";");
        return name;
      }
      for (let i = 0; i < frame.stack.length; i++)
        frame.stack[i] = merge(thenFrame.stack[i], frame.stack[i]);
      for (const [slot, value] of frame.locals) {
        if (thenFrame.locals.has(slot)) frame.locals.set(slot, merge(thenFrame.locals.get(slot), value));
        else frame.locals.delete(slot);
      }
    }

    emit(lines, test, "if (" + predicate + ") {");
    for (const line of thenLines) lines.push({ ...line, text: "  " + line.text });
    if (elseLines.length) {
      emit(lines, test, "} else {");
      for (const line of elseLines) lines.push({ ...line, text: "  " + line.text });
    }
    emit(lines, rows[join - 1], "}");
    if (join < rows.length) walk(join, rows.length, frame, lines, true);
    return { status: "structured", lines };
  } catch (error) {
    if (error instanceof LiftFailure) return unavailable(error.message);
    throw error;
  }
}
