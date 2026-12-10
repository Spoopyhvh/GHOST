import { Parser, version } from "acorn";

const fileLimit = 256 * 1024;
const rowLimit = 8192;
const functionTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const otherScopes = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "SwitchStatement",
  "CatchClause",
  "ClassExpression",
  "ClassDeclaration",
  "StaticBlock",
]);

function parse(text) {
  const options = {
    ecmaVersion: "latest",
    sourceType: "module",
    locations: true,
  };
  try {
    return { tree: Parser.parse(text, options), sourceType: "module" };
  } catch (moduleError) {
    if (!(moduleError instanceof SyntaxError)) throw moduleError;
    return {
      tree: Parser.parse(text, { ...options, sourceType: "script" }),
      sourceType: "script",
    };
  }
}

const noValue = Symbol("unresolved");
function pureValue(node, depth = 0) {
  if (depth >= 8) return noValue;
  if (
    node.type === "Literal" &&
    (typeof node.value === "boolean" ||
      Number.isSafeInteger(node.value) ||
      typeof node.value === "string")
  )
    return node.value;
  if (node.type !== "BinaryExpression") return noValue;
  const left = pureValue(node.left, depth + 1),
    right = pureValue(node.right, depth + 1);
  if (left === noValue || right === noValue) return noValue;
  if (node.operator === "===") return left === right;
  if (node.operator === "!==") return left !== right;
  if (
    node.operator === "+" &&
    typeof left === "string" &&
    typeof right === "string"
  )
    return left.length + right.length <= 1024 ? left + right : noValue;
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right))
    return noValue;
  const result = {
    "+": () => left + right,
    "-": () => left - right,
    "*": () => left * right,
  };
  if (!Object.hasOwn(result, node.operator)) return noValue;
  const value = result[node.operator]();
  return Number.isSafeInteger(value) ? value : noValue;
}

function propertyName(node, parent, role) {
  if (!parent) return false;
  if (
    [
      "MemberExpression",
      "Property",
      "MethodDefinition",
      "PropertyDefinition",
    ].includes(parent.type) &&
    !parent.computed &&
    ["key", "property"].includes(role)
  )
    return true;
  if (
    ["LabeledStatement", "BreakStatement", "ContinueStatement"].includes(
      parent.type,
    ) &&
    role === "label"
  )
    return true;
  if (
    ["ImportSpecifier", "ExportSpecifier"].includes(parent.type) &&
    ["imported", "exported"].includes(role)
  )
    return true;
  return node.type === "PrivateIdentifier";
}

export function analyzeJavaScript(bytes) {
  if (!bytes.length || bytes.length > fileLimit)
    throw Error("Expected up to 256 KiB of JavaScript");
  let source;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error("JavaScript source is not valid UTF-8");
  }
  const { tree, sourceType } = parse(source);
  const functions = [],
    scopes = [],
    bindings = [],
    references = [],
    ast = [],
    diagnostics = [],
    edits = [];
  const idBindings = new WeakSet();
  const byteOffsets = new Uint32Array(source.length + 1);
  let byte = bytes.length - Buffer.byteLength(source);
  for (let i = 0; i < source.length; ) {
    const cp = source.codePointAt(i);
    byteOffsets[i++] = byte;
    if (cp > 0xffff) byteOffsets[i++] = byte;
    byte += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  byteOffsets[source.length] = byte;
  function span(node) {
    return {
      start: byteOffsets[node.start],
      end: byteOffsets[node.end],
      line: node.loc.start.line,
      column: node.loc.start.column + 1,
    };
  }

  function scope(parent, kind) {
    const result = { id: "s" + scopes.length, kind, parent, names: new Map() };
    scopes.push(result);
    return result;
  }
  function bind(node, at, kind) {
    if (!node) return;
    if (node.type !== "Identifier") {
      at.opaque = true;
      diagnostics.push({
        ...span(node),
        message: "Complex binding pattern is unresolved",
      });
      return;
    }
    idBindings.add(node);
    const binding = {
      id: "v" + bindings.length,
      name: node.name,
      scope: at.id,
      kind,
      ...span(node),
    };
    if (at.names.has(node.name)) at.names.set(node.name, null);
    else at.names.set(node.name, binding.id);
    bindings.push(binding);
  }

  let hasDynamicScope = false;
  const entries = [];
  function walk(node, inherited, parent, parentId, role, depth) {
    if (ast.length >= rowLimit || depth > 96)
      throw Error("JavaScript tree budget exceeded");
    const id = "n" + ast.length;
    const row = { id, parent: parentId, role, type: node.type, ...span(node) };
    ast.push(row);
    const inFunction = functionTypes.has(node.type);
    const createsScope =
      inFunction ||
      node.type === "BlockStatement" ||
      otherScopes.has(node.type);
    const here = createsScope
      ? scope(inherited, inFunction ? "function" : node.type === "StaticBlock" ? "static-block" : "block")
      : inherited;
    row.scope = here.id;

    if (
      sourceType === "script" &&
      node.type === "FunctionDeclaration" &&
      inherited.kind === "block"
    )
      hasDynamicScope = true;
    if (inFunction) {
      bind(
        node.id,
        node.type === "FunctionDeclaration" ? inherited : here,
        "function",
      );
      for (const param of node.params) bind(param, here, "parameter");
      functions.push({
        id: "f" + functions.length,
        name:
          node.id?.name ??
          (parent?.type === "VariableDeclarator" ? parent.id.name : null) ??
          "<anonymous>",
        parameters: node.params.map((param) =>
          param.type === "Identifier" ? param.name : null,
        ),
        async: node.async,
        generator: node.generator ?? false,
        node: id,
        ...span(node),
      });
    }
    if (node.type === "VariableDeclaration") {
      let home = here;
      if (node.kind === "var")
        while (home.parent && home.kind !== "function" && home.kind !== "static-block")
          home = home.parent;
      for (const item of node.declarations) bind(item.id, home, node.kind);
    }
    if (node.type === "CatchClause") bind(node.param, here, "catch");
    if (node.type === "ClassDeclaration") {
      bind(node.id, inherited, "class");
      bind(node.id, here, "class-name");
    }
    if (node.type === "ClassExpression") bind(node.id, here, "class");
    if (node.type === "ImportDeclaration")
      for (const specifier of node.specifiers)
        bind(specifier.local, here, "import");
    if (
      node.type === "WithStatement" ||
      (node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "eval")
    )
      hasDynamicScope = true;
    if (node.type === "Identifier") {
      row.name = node.name;
      entries.push({ node, parent, role, row, here });
    }
    if (node.type === "BinaryExpression") {
      const value = pureValue(node);
      if (value !== noValue) {
        const literal = Object.is(value, -0) ? "-0" : JSON.stringify(value);
        edits.push({
          ...span(node),
          startIndex: node.start,
          endIndex: node.end,
          node: id,
          original: source.slice(node.start, node.end),
          replacement: "(" + literal + ")",
          rule: "primitive-constant-fold",
          explanation:
            "Both operands are literal primitive values with a bounded exact result.",
        });
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === "loc") continue;
      // The switch selector runs before the case declarations enter scope.
      const childScope = node.type === "SwitchStatement" && key === "discriminant" ? inherited : here;
      if (child?.type) walk(child, childScope, node, id, key, depth + 1);
      else if (Array.isArray(child))
        for (const item of child)
          if (item?.type) walk(item, childScope, node, id, key, depth + 1);
    }
  }

  walk(tree, scope(null, "program"), null, null, "root", 0);
  for (const { node, parent, role, row, here } of entries) {
    if (idBindings.has(node) || propertyName(node, parent, role)) continue;
    let found = null;
    for (let at = here; !hasDynamicScope && at; at = at.parent) {
      if (at.opaque) break;
      if (!at.names.has(node.name)) continue;
      found = at.names.get(node.name);
      break;
    }
    references.push({
      node: row.id,
      name: node.name,
      binding: found,
      scope: here.id,
      ...span(node),
    });
  }
  const transformations = [];
  let simplifiedSource = "",
    cursor = 0;
  for (const { startIndex, endIndex, ...edit } of edits) {
    if (startIndex < cursor) continue;
    simplifiedSource += source.slice(cursor, startIndex) + edit.replacement;
    cursor = endIndex;
    transformations.push(edit);
  }
  simplifiedSource += source.slice(cursor);
  if (transformations.length) parse(simplifiedSource);
  if (hasDynamicScope)
    diagnostics.push({
      message:
        "Binding resolution withheld because dynamic or legacy block scoping was observed",
    });
  return {
    info: {
      kind: "javascript",
      sourceType,
      parser: "Acorn " + version,
      offsetUnit: "byte",
      status: diagnostics.length ? "partial" : "parsed",
    },
    ast,
    functions,
    scopes: scopes.map((row) => ({
      id: row.id,
      parent: row.parent?.id ?? null,
      kind: row.kind,
    })),
    bindings,
    references,
    transformations,
    simplifiedSource,
    diagnostics,
  };
}
