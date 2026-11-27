import { sourceCFG } from "./source-flow.mjs";

const literals = new Set([
  "NilLiteral",
  "BooleanLiteral",
  "StringLiteral",
  "NumericLiteral",
]);
const callKinds = new Set([
  "CallExpression",
  "TableCallExpression",
  "StringCallExpression",
]);

const displayName = (name) => Buffer.from(name, "latin1").toString("utf8");

export function children(node) {
  const result = [];
  for (const [key, value] of Object.entries(node)) {
    if (["loc", "range", "comments"].includes(key)) continue;
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) if (item?.type) result.push([key, item]);
  }
  return result;
}

export function location(node) {
  return {
    start: node.range[0],
    end: node.range[1],
    line: node.loc.start.line,
    column: node.loc.start.column + 1,
    endLine: node.loc.end.line,
    endColumn: node.loc.end.column + 1,
  };
}

function newScope(fn, parent = null) {
  return { fn, parent, names: new Map() };
}

function lookup(scope, name) {
  for (let current = scope; current; current = current.parent) {
    if (current.names.has(name)) return current.names.get(name);
  }
  return null;
}

export function inspectScopes(tree, rows, dialect, hasAttribute) {
  const bindings = [],
    functions = [],
    bodies = [],
    xrefs = [],
    constants = [],
    callSites = [];
  const captured = new Map();
  const addFunction = (node, parent, name, kind) => {
    const fn = {
      id: "f" + functions.length,
      parent: parent?.id ?? null,
      name: displayName(name),
      kind,
      parameters: [],
      vararg: kind === "chunk",
      upvalues: [],
      ...location(node),
    };
    functions.push(fn);
    captured.set(fn.id, new Set());
    bodies.push(node.body);
    return fn;
  };
  const root = addFunction(tree, null, "<chunk>", "chunk");
  const rootScope = newScope(root);
  const lexicalEnvironment = !["5.1", "LuaJIT"].includes(dialect);
  function declaration(scope, node, kind, name = node.name) {
    const binding = {
      id: "v" + bindings.length,
      kind,
      name: displayName(name),
      function: scope.fn.id,
      declaration: rows.get(node)?.id ?? null,
      ...location(node),
      attribute: hasAttribute.get(node.range[0]) ?? null,
    };
    bindings.push(binding);
    scope.names.set(name, binding);
    if (node.type === "Identifier") {
      Object.assign(rows.get(node), {
        binding: binding.id,
        reference: "declaration",
        function: scope.fn.id,
      });
    }
    return binding;
  }
  if (lexicalEnvironment) declaration(rootScope, tree, "environment", "_ENV");

  function capture(scope, binding) {
    for (
      let fn = scope.fn;
      fn && fn.id !== binding.function;
      fn = fn.parent === null ? null : functions[Number(fn.parent.slice(1))]
    ) {
      const seen = captured.get(fn.id);
      if (seen.has(binding.id)) continue;
      seen.add(binding.id);
      fn.upvalues.push({
        binding: binding.id,
        name: binding.name,
        owner: binding.function,
        start: binding.start,
        line: binding.line,
        column: binding.column,
      });
    }
  }
  function reference(name, scope, access) {
    let binding = lookup(scope, name.name);
    const namedBinding = binding;
    const kind = binding
      ? binding.function === scope.fn.id
        ? "local"
        : "upvalue"
      : "global";
    if (kind === "upvalue") capture(scope, binding);
    if (kind === "global" && lexicalEnvironment) {
      binding = lookup(scope, "_ENV");
      if (binding) capture(scope, binding);
    }
    const row = rows.get(name);
    Object.assign(row, {
      binding: namedBinding?.id ?? null,
      reference: kind,
      access,
    });
    xrefs.push({
      node: row.id,
      function: scope.fn.id,
      kind,
      access,
      target: namedBinding?.id ?? null,
      name: displayName(name.name),
      ...location(name),
      ...(kind === "global" && binding ? { environment: binding.id } : {}),
    });
    if (namedBinding && access === "write") namedBinding.reassigned = true;
    return namedBinding;
  }
  function dottedName(node) {
    if (!node) return "<anonymous>";
    if (node.type === "Identifier") return node.name;
    if (node.type === "MemberExpression") {
      return dottedName(node.base) + node.indexer + node.identifier.name;
    }
    return "<computed>";
  }

  function body(nodes, scope) {
    for (const statement of nodes) visit(statement, scope);
  }
  function visit(node, scope, role = "", inferredName) {
    const row = rows.get(node);
    row.function = scope.fn.id;
    if (literals.has(node.type)) {
      const kind = node.type.slice(0, -7).toLowerCase();
      const constant = {
        id: "k" + constants.length,
        function: scope.fn.id,
        kind,
        raw: row.raw,
        ...location(node),
        value:
          node.type === "NumericLiteral" &&
          Number.isInteger(node.value) &&
          !Number.isSafeInteger(node.value)
            ? null
            : row.value,
      };
      if (kind === "numeric")
        constant.rawCarriesExactSpelling = !row.rawPreviewTruncated;
      if (kind === "string") {
        constant.byteLength = node.value.length;
        constant.bytes = Buffer.from(
          node.value.slice(0, 4096),
          "latin1",
        ).toString("hex");
      }
      constants.push(constant);
      xrefs.push({
        function: scope.fn.id,
        node: row.id,
        kind: "constant",
        name: kind,
        target: constant.id,
        ...location(node),
      });
      return constant;
    }
    switch (node.type) {
      case "Identifier":
        return role === "field"
          ? null
          : reference(node, scope, role === "write" ? "write" : "read");
      case "LocalStatement": {
        const init = node.init.map((value, i) =>
          visit(value, scope, "", node.variables[i]?.name),
        );
        for (const [index, name] of node.variables.entries()) {
          const binding = declaration(scope, name, "local");
          if (init[index]?.cfgFunction)
            binding.functionValue = init[index].cfgFunction.id;
        }
        return;
      }
      case "AssignmentStatement":
        for (const value of node.init) visit(value, scope);
        for (const target of node.variables) visit(target, scope, "write");
        return;
      case "FunctionDeclaration": {
        const name = node.identifier
          ? dottedName(node.identifier)
          : (inferredName ?? "<anonymous>");
        const fn = addFunction(
          node,
          scope.fn,
          name,
          node.isLocal ? "local" : node.identifier ? "declaration" : "closure",
        );
        row.declaresFunction = fn.id;
        if (node.isLocal) {
          declaration(scope, node.identifier, "local-function").functionValue =
            fn.id;
        } else if (node.identifier) {
          visit(node.identifier, scope, "write");
        }
        const inner = newScope(fn, scope);
        if (node.identifier?.indexer === ":") {
          declaration(inner, node.identifier, "parameter", "self");
          fn.parameters.push("self");
        }
        for (const parameter of node.parameters) {
          rows.get(parameter).function = fn.id;
          if (parameter.type === "VarargLiteral") fn.vararg = true;
          else {
            declaration(inner, parameter, "parameter");
            fn.parameters.push(displayName(parameter.name));
          }
        }
        body(node.body, inner);
        return { cfgFunction: fn };
      }
      case "MemberExpression":
        row.access = role === "write" ? "write" : "read";
        visit(node.base, scope);
        visit(node.identifier, scope, "field");
        return;
      case "IndexExpression":
        row.access = role === "write" ? "write" : "read";
        visit(node.base, scope);
        visit(node.index, scope);
        return;
      case "TableKeyString":
        visit(node.key, scope, "field");
        visit(node.value, scope);
        return;
      case "GotoStatement":
      case "LabelStatement":
        visit(node.label, scope, "field");
        return;
      case "IfStatement":
        for (const clause of node.clauses) {
          rows.get(clause).function = scope.fn.id;
          if (clause.condition) visit(clause.condition, scope);
          body(clause.body, newScope(scope.fn, scope));
        }
        return;
      case "WhileStatement":
        visit(node.condition, scope);
        body(node.body, newScope(scope.fn, scope));
        return;
      case "RepeatStatement": {
        const inner = newScope(scope.fn, scope);
        body(node.body, inner);
        visit(node.condition, inner);
        return;
      }
      case "DoStatement":
        body(node.body, newScope(scope.fn, scope));
        return;
      case "ForGenericStatement":
      case "ForNumericStatement": {
        for (const value of node.iterators ??
          [node.start, node.end, node.step].filter(Boolean))
          visit(value, scope);
        const inner = newScope(scope.fn, scope);
        for (const name of node.variables ?? [node.variable])
          declaration(inner, name, "loop-local");
        body(node.body, inner);
        return;
      }
      default:
        for (const [, child] of children(node)) visit(child, scope);
        if (callKinds.has(node.type)) {
          callSites.push({
            from: scope.fn.id,
            node: row.id,
            name: displayName(dottedName(node.base)),
            ...location(node),
            binding:
              node.base.type === "Identifier"
                ? lookup(scope, node.base.name)
                : null,
            directFunction: rows.get(node.base).declaresFunction ?? null,
          });
        }
    }
  }

  rows.get(tree).function = root.id;
  body(tree.body, rootScope);
  const callGraph = callSites.map(({ binding, directFunction, ...site }) => {
    const target = directFunction ?? binding?.functionValue ?? null;
    return {
      ...site,
      target,
      confidence: directFunction
        ? "literal function"
        : target && !binding.reassigned
          ? "lexical candidate"
          : "unresolved",
      ...(binding?.reassigned
        ? { target: null, reason: "Binding is assigned after declaration." }
        : {}),
    };
  });
  for (const [index, fn] of functions.entries()) {
    fn.cfg = sourceCFG(bodies[index], fn, rows);
  }
  return { bindings, functions, constants, xrefs, callGraph };
}
