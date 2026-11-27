// Evaluate only primitive values with equivalent results in the supported dialects.
const notKnown = undefined;
const safeInteger = (value) =>
  Number.isInteger(value) && value >= -2147483647 && value <= 2147483647;
const truth = (value) => value !== false && value !== null;
const operations = new Map([
  ["+", (a, b) => a + b],
  ["-", (a, b) => a - b],
  ["*", (a, b) => a * b],
  ["<", (a, b) => a < b],
  ["<=", (a, b) => a <= b],
  [">", (a, b) => a > b],
  [">=", (a, b) => a >= b],
]);
const maxString = 4096;

export function valueOf(node, depth = 0) {
  if (!node || depth >= 48) return notKnown;
  const child = (value) => valueOf(value, depth + 1);
  switch (node.type) {
    case "NilLiteral":
      return null;
    case "BooleanLiteral":
      return node.value;
    case "StringLiteral":
      return !node.dialectDependent && node.value?.length <= maxString ? node.value : notKnown;
    case "NumericLiteral":
      // Avoid rounding, integer/float type changes, locale and dialect-specific suffixes.
      return /^\d+$/.test(node.raw) && safeInteger(node.value)
        ? node.value
        : notKnown;
    case "UnaryExpression": {
      const value = child(node.argument);
      if (value === notKnown) return notKnown;
      if (node.operator === "not") return !truth(value);
      if (node.operator === "-" && typeof value === "number" && value !== 0)
        return -value;
      if (node.operator === "#" && typeof value === "string")
        return value.length;
      return notKnown;
    }
    case "LogicalExpression": {
      const left = child(node.left);
      if (left === notKnown) return notKnown;
      const shortCircuit = node.operator === "and" ? !truth(left) : truth(left);
      return shortCircuit ? left : child(node.right);
    }
    case "BinaryExpression": {
      const left = child(node.left),
        right = child(node.right),
        op = node.operator;
      if (left === notKnown || right === notKnown) return notKnown;
      if (op === "==" || op === "~=") return (left === right) === (op === "==");
      if (
        op === ".." &&
        typeof left === "string" &&
        typeof right === "string"
      ) {
        return left.length + right.length <= maxString
          ? left + right
          : notKnown;
      }
      if (
        typeof left !== "number" ||
        typeof right !== "number" ||
        !operations.has(op)
      )
        return notKnown;
      const result = operations.get(op)(left, right);
      // IEEE negative zero differs from positive zero in Lua 5.1 and 5.2.
      if (Object.is(result, -0)) return notKnown;
      return typeof result === "boolean" || safeInteger(result)
        ? result
        : notKnown;
    }
    case "MemberExpression":
    case "IndexExpression": {
      if (
        node.base.type !== "TableConstructorExpression" ||
        node.indexer === ":"
      )
        return notKnown;
      const wanted = node.identifier ? node.identifier.name : child(node.index);
      if (typeof wanted !== "string") return notKnown;
      const fields = new Map();
      for (const entry of node.base.fields) {
        // Only fresh tables whose keys are unique names and whose values are pure.
        if (entry.type !== "TableKeyString" || fields.has(entry.key.name))
          return notKnown;
        const value = child(entry.value);
        if (value === notKnown) return notKnown;
        fields.set(entry.key.name, value);
      }
      return fields.has(wanted) ? fields.get(wanted) : null;
    }
    default:
      return notKnown;
  }
}

export function branchTruth(node) {
  const value = valueOf(node);
  return value === notKnown ? null : truth(value);
}

function luaLiteral(value) {
  if (value === null) return "nil";
  if (typeof value === "number")
    return value < 0 ? "(" + value + ")" : String(value);
  if (typeof value === "boolean") return String(value);
  // Lua strings are bytes. Decimal escapes work across all the supported dialects.
  return (
    '"' +
    value.replace(
      /[^\x20-\x21\x23-\x5b\x5d-\x7e]/g,
      (c) => "\\" + String(c.charCodeAt(0)).padStart(3, "0"),
    ) +
    '"'
  );
}

const explain = new Map([
  [
    "UnaryExpression",
    ["fold-unary", "Evaluated a pure primitive unary operation."],
  ],
  [
    "BinaryExpression",
    ["fold-binary", "Both operands are known primitives with an exact result."],
  ],
  [
    "LogicalExpression",
    [
      "fold-short-circuit",
      "The first operand determines whether the second is evaluated.",
    ],
  ],
  [
    "MemberExpression",
    [
      "fold-fresh-table",
      "A fresh table has unique constant keys, pure values and no metatable.",
    ],
  ],
  [
    "IndexExpression",
    [
      "fold-fresh-table",
      "A fresh table has unique constant keys, pure values and no metatable.",
    ],
  ],
]);

function redundantLocal(node, rows, bindingTypes) {
  if (
    node.type !== "AssignmentStatement" ||
    node.variables.length !== 1 ||
    node.init.length !== 1
  )
    return false;
  const [left] = node.variables,
    [right] = node.init;
  if (left.type !== "Identifier" || right.type !== "Identifier") return false;
  const leftRef = rows.get(left),
    rightRef = rows.get(right);
  return (
    leftRef.reference === "local" &&
    leftRef.binding === rightRef.binding &&
    bindingTypes.get(leftRef.binding) === null
  );
}

export function simplify(source, ast, rows, bindings, hasGoto) {
  const changes = [];
  // Earlier offsets sort first, and parent edits take priority over child edits.
  const ordered = ast
    .slice()
    .sort(
      (a, b) =>
        a.node.range[0] - b.node.range[0] || b.node.range[1] - a.node.range[1],
    );
  const bindingTypes = new Map(
    bindings.map((binding) => [binding.id, binding.attribute]),
  );
  let cursor = 0;
  for (const { node, row } of ordered) {
    if (row.start < cursor) continue;
    let replacement, rationale;
    if (
      !hasGoto &&
      ((node.type === "WhileStatement" &&
        branchTruth(node.condition) === false) ||
        (node.type === "IfStatement" &&
          node.clauses.every(
            (clause) => branchTruth(clause.condition) === false,
          )))
    ) {
      replacement = "do end";
      rationale = [
        "remove-unreachable-body",
        "Each condition is provably false and the file has no goto or label.",
      ];
    } else if (redundantLocal(node, rows, bindingTypes)) {
      replacement = "do end";
      rationale = [
        "remove-self-assignment",
        "Both names resolve to the same ordinary local, so the assignment preserves its value.",
      ];
    } else if (
      explain.has(node.type) &&
      !["base", "variables", "identifier"].includes(row.role)
    ) {
      // Preserve Lua call sugar and avoid editing l-values or a prefix's base.
      if (row.role === "argument" && row.parentType === "StringCallExpression")
        continue;
      const value = valueOf(node);
      if (value === notKnown) continue;
      replacement = luaLiteral(value);
      rationale = explain.get(node.type);
    } else {
      continue;
    }
    const before = source.slice(row.start, row.end);
    // Retain source line numbering and explicit token separation.
    const newlines = before.match(/\r\n|\n\r|[\r\n]/g)?.join("") ?? "";
    replacement = " " + replacement + " " + newlines;
    changes.push({
      id: "t" + changes.length,
      kind: rationale[0],
      justification: rationale[1],
      start: row.start,
      end: row.end,
      line: row.line,
      column: row.column,
      node: row.id,
      replacement,
      originalPreview: Buffer.from(before.slice(0, 256), "latin1").toString(
        "utf8",
      ),
    });
    cursor = row.end;
  }
  const parts = [];
  cursor = 0;
  for (const change of changes) {
    parts.push(source.slice(cursor, change.start), change.replacement);
    cursor = change.end;
  }
  parts.push(source.slice(cursor));
  return { source: parts.join(""), transformations: changes };
}
