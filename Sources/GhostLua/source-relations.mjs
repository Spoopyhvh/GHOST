// Observations refer to lexical bindings, never to a presumed runtime table identity.
const displayBytes = (value) => Buffer.from(value, "latin1").toString("utf8");

export function sourceRelations(items, rows, semantic) {
  const modules = [],
    fields = [],
    types = [];
  const typeOf = new Map([
    ["StringLiteral", "string"],
    ["TableConstructorExpression", "table"],
    ["FunctionDeclaration", "function"],
    ["BooleanLiteral", "boolean"],
    ["NilLiteral", "nil"],
    ["NumericLiteral", "number"],
  ]);
  const calls = new Map(semantic.callGraph.map((c) => [c.node, c]));
  const byFunction = new Map(semantic.functions.map((f) => [f.id, []]));
  const returns = [],
    argumentsAtCalls = [];
  for (const { node, row } of items) {
    const at = {
      node: row.id,
      function: row.function,
      start: row.start,
      end: row.end,
      line: row.line,
    };
    if (node.type === "ReturnStatement") {
      const observations = node.arguments.map(
        (expr) => typeOf.get(expr.type) ?? "unknown",
      );
      const last = node.arguments.at(-1)?.type;
      const open = [
        "CallExpression",
        "TableCallExpression",
        "StringCallExpression",
        "VarargLiteral",
      ].includes(last);
      const result = {
        ...at,
        types: observations,
        arity: open ? null : observations.length,
        mayExpandFinalResult: open,
      };
      returns.push(result);
      byFunction.get(at.function)?.push(result);
    }
    const call = calls.get(row.id);
    if (call?.target) {
      const args = Array.isArray(node.arguments) ? node.arguments : [node.arguments ?? node.argument].filter(Boolean);
      const receiver = node.base?.indexer === ":" ? 1 : 0;
      args.forEach((arg, index) => {
        const type = typeOf.get(arg.type);
        if (type)
          argumentsAtCalls.push({
            ...at,
            callee: call.target,
            parameter: index + receiver + 1,
            type,
            confidence: call.confidence,
            scope: "at this call site",
          });
      });
    }
    if (node.type === "LocalStatement") {
      for (const [i, init] of node.init.entries()) {
        const binding = rows.get(node.variables[i])?.binding;
        const type = typeOf.get(init.type);
        if (binding && type)
          types.push({ ...at, binding, type, scope: "initializer only" });
      }
    }
    if (["MemberExpression", "IndexExpression"].includes(node.type)) {
      const base = rows.get(node.base),
        key = node.identifier ?? node.index;
      if (node.base.type === "Identifier")
        fields.push({
          ...at,
          base: base.binding ?? null,
          name: base.name ?? node.base.name,
          field:
            node.identifier?.name ??
            (key.type === "StringLiteral" && !key.dialectDependent
              ? displayBytes(key.value)
              : null),
          access: row.access,
          dispatch: "may invoke a metamethod",
        });
    }
    if (
      ["CallExpression", "StringCallExpression"].includes(node.type) &&
      node.base.name === "require" &&
      rows.get(node.base)?.reference === "global"
    ) {
      const arg = node.argument ?? node.arguments?.[0];
      modules.push({
        ...at,
        module:
          arg?.type === "StringLiteral" && !arg.dialectDependent
            ? displayBytes(arg.value)
            : null,
        certainty: "candidate",
        reason: "global require and runtime loader are replaceable",
      });
    }
  }
  const returnedCalls = [];
  for (const { node, row } of items) {
    if (node.type !== "ReturnStatement" || node.arguments.length !== 1)
      continue;
    const call = calls.get(rows.get(node.arguments[0])?.id);
    if (!call?.target) continue;
    // Report a bounded sample of explicit callee returns. No exclusivity or termination claim.
    const candidates = byFunction.get(call.target) ?? [];
    returnedCalls.push({
      function: row.function,
      node: row.id,
      line: row.line,
      start: row.start,
      end: row.end,
      callee: call.target,
      confidence: call.confidence,
      possibleReturns: candidates.slice(0, 8).map((r) => r.node),
      totalExplicitReturns: candidates.length,
    });
  }
  return { modules, fields, types, returns, argumentsAtCalls, returnedCalls };
}
