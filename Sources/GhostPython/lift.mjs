const safeBinary =
  /^(?:BINARY_(?:ADD|SUBTRACT|MULTIPLY|TRUE_DIVIDE|FLOOR_DIVIDE|MODULO|POWER|MATRIX_MULTIPLY|LSHIFT|RSHIFT|AND|OR|XOR|OP)|INPLACE_(?:ADD|SUBTRACT|MULTIPLY))$/;
const comparisonFlags = new Map([
  ["IS_OP", ["is", "is not"]],
  ["CONTAINS_OP", ["in", "not in"]],
]);
const noOperations = new Set(["EXTENDED_ARG", "CACHE", "RESUME", "NOP"]);

export function liftStraightLine(code, instructions, cfg) {
  if (
    instructions.length > 256 ||
    cfg.status !== "decoded" ||
    cfg.nodes.length !== 1 ||
    cfg.edges.length !== 0
  )
    return {
      status: "unavailable",
      reason: "Requires a small straight-line normal-flow function",
      lines: [],
    };
  const stack = [];
  const lines = [];
  function statement(row, text) {
    lines.push({
      address: row.address,
      offset: row.offset,
      fileOffset: row.fileOffset,
      operation: row.mnemonic,
      text,
    });
  }
  function value(row, description) {
    const name = "t" + lines.length;
    statement(row, name + " = " + description);
    stack.push(name);
  }
  for (const row of instructions) {
    const name = row.mnemonic;
    if (noOperations.has(name)) continue;
    const flaggedComparison = comparisonFlags.get(name)?.[row.argument];
    if (name === "LOAD_FAST")
      value(row, "read_local(" + JSON.stringify(row.operand) + ")");
    else if (
      name === "LOAD_CONST" &&
      code.constants[row.constantIndex].kind !== "code"
    )
      value(row, "read_constant(" + row.constantIndex + ")");
    else if (
      stack.length >= 2 &&
      (safeBinary.test(name) ||
        name === "COMPARE_OP" ||
        flaggedComparison !== undefined)
    ) {
      const right = stack.pop(),
        left = stack.pop();
      const operator =
        name === "BINARY_OP" || name === "COMPARE_OP"
          ? row.operand
          : flaggedComparison;
      const operation =
        operator === undefined ? "" : JSON.stringify(operator) + ", ";
      value(row, name + "(" + operation + left + ", " + right + ")");
    } else if (name === "STORE_FAST" && stack.length >= 1)
      statement(
        row,
        "write_local(" + JSON.stringify(row.operand) + ", " + stack.pop() + ")",
      );
    else if (
      name === "RETURN_VALUE" &&
      stack.length === 1 &&
      row.index === instructions.length - 1
    ) {
      statement(row, "return " + stack.pop());
      return {
        status: "straight-line",
        semantics: "Symbolic stack operations only, including Python dispatch",
        lines,
      };
    } else {
      return {
        status: "unavailable",
        reason: "Stack reconstruction cannot model " + name,
        lines: [],
      };
    }
    if (stack.length > code.stackSize)
      return {
        status: "unavailable",
        reason: "Recorded stack bound exceeded",
        lines: [],
      };
  }
  return {
    status: "unavailable",
    reason: "No complete modeled return",
    lines: [],
  };
}
