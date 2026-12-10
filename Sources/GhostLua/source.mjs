import { sourceRelations } from "./source-relations.mjs";
import { createHash } from "node:crypto";
import lua from "luaparse";
import { children, inspectScopes, location } from "./source-scope.mjs";
import { simplify } from "./simplify.mjs";

const profiles = ["5.1", "5.2", "5.3", "5.4", "LuaJIT"];
const maxBytes = 512 * 1024;
const maxTokens = 16_384;
const maxNodes = 16_384;
const maxDepth = 160;
const tokenNames = new Map(
  Object.entries(lua.tokenTypes).map(([key, type]) => [type, key]),
);
const display = (bytes) => Buffer.from(bytes, "latin1").toString("utf8");

// luaparse 0.3.1 reports an invalid character through its parser lookahead,
// which is module state. Wait-mode lexing has no lookahead of its own: on a
// fresh module the report fails with a TypeError, and after any earlier parse
// it names a stale token from that parse. Rebuild the SyntaxError at the first
// character luaparse would read after the previous token, its whitespace and
// its comments, so the diagnostic depends only on this source.
function invalidSymbol(source, from) {
  let index = from;
  for (;;) {
    while (index < source.length && /[\t\n\v\f\r ]/.test(source[index])) index++;
    if (!source.startsWith("--", index)) break;
    const long = /^--\[(=*)\[/.exec(source.slice(index, index + 140));
    if (long) {
      const close = source.indexOf("]" + long[1] + "]", index + long[0].length);
      if (close < 0) break;
      index = close + long[1].length + 2;
    } else {
      const end = source.slice(index).search(/[\r\n]/);
      index = end < 0 ? source.length : index + end;
    }
  }
  const before = source.slice(0, index);
  const line = before.split(/\r\n|\n\r|\r|\n/).length;
  const column = index - Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
  const symbol = display(source.slice(index, index + 1));
  const error = new SyntaxError(`[${line}:${column}] unexpected symbol '${symbol}'`);
  return Object.assign(error, { index, line, column });
}

function lexer(source, dialect, tokens) {
  const options = {
    wait: true,
    ranges: true,
    locations: true,
    comments: true,
    luaVersion: dialect === "5.4" ? "5.3" : dialect,
    extendedIdentifiers: dialect === "LuaJIT",
    encodingMode: "pseudo-latin1",
  };
  const iterator = lua.parse(source, options);
  const lexemes = [];
  let delimiterDepth = 0;
  const next = () => {
    try {
      return iterator.lex();
    } catch (error) {
      const invalid = error instanceof TypeError ||
        (error instanceof SyntaxError && /^\[\d+:\d+\] unexpected symbol '[\s\S]' near /.test(error.message));
      if (!invalid) throw error;
      throw invalidSymbol(source, lexemes.at(-1)?.range[1] ?? 0);
    }
  };
  for (let token; (token = next()).type !== lua.tokenTypes.EOF; ) {
    if (tokens.length >= maxTokens) throw Error("Token budget exceeded");
    if (token.type === lua.tokenTypes.Punctuator) {
      if (
        ["(", "[", "{"].includes(token.value) &&
        ++delimiterDepth > maxDepth
      ) {
        throw Error("Delimiter nesting budget exceeded");
      }
      if ([")", "]", "}"].includes(token.value)) delimiterDepth--;
    }
    const [start, end] = token.range;
    const raw = source.slice(start, Math.min(end, start + 256));
    tokens.push({
      id: "tok" + tokens.length,
      type: tokenNames.get(token.type),
      raw: display(raw),
      start,
      end,
      line: token.line,
      column: start - token.lineStart + 1,
      previewTruncated: end - start > raw.length,
    });
    lexemes.push(token);
  }
  return { options, lexemes };
}

function prepareHeader(source) {
  const blank = (prefix) => " ".repeat(prefix.length);
  const withoutBOM = source.startsWith("\xef\xbb\xbf")
    ? "   " + source.slice(3)
    : source;
  if (
    withoutBOM.trimStart().startsWith("#!") &&
    (source.startsWith("#!") || source.startsWith("\xef\xbb\xbf#!"))
  ) {
    return withoutBOM.replace(/^[^\r\n]*/, blank);
  }
  return withoutBOM;
}

function maskLocalAttributes(source, lexemes) {
  const attributes = new Map(),
    pieces = [];
  let previous = 0;
  for (let n = 0; n < lexemes.length; n++) {
    if (
      lexemes[n].type !== lua.tokenTypes.Keyword ||
      lexemes[n].value !== "local"
    )
      continue;
    let closeCount = 0;
    while (lexemes[n + 1]?.type === lua.tokenTypes.Identifier) {
      n++;
      if (lexemes[n + 1]?.value === "<") {
        const declaration = lexemes[n],
          attribute = lexemes[n + 2];
        const tag = attribute?.value;
        if (
          attribute?.type !== lua.tokenTypes.Identifier ||
          !["const", "close"].includes(tag) ||
          lexemes[n + 3]?.value !== ">"
        ) {
          throw Error("Invalid Lua 5.4 local attribute");
        }
        if (tag === "close" && ++closeCount > 1)
          throw Error("Multiple <close> variables in one declaration");
        attributes.set(declaration.range[0], tag);
        const start = lexemes[n + 1].range[0],
          end = lexemes[n + 3].range[1];
        pieces.push(
          source.slice(previous, start),
          source.slice(start, end).replace(/[^\r\n]/g, " "),
        );
        previous = end;
        n += 3;
      }
      if (lexemes[n + 1]?.value !== ",") break;
      n++;
    }
  }
  pieces.push(source.slice(previous));
  return { masked: pieces.join(""), attributes };
}

function parseSource(source, dialect, tokens) {
  const input = prepareHeader(source);
  // The upstream delimiter matcher walks each '=' for every candidate close.
  if (/\[={129}/.test(input))
    throw Error("Long bracket delimiter budget exceeded");
  const { options, lexemes } = lexer(input, dialect, tokens);
  const { masked, attributes } =
    dialect === "5.4"
      ? maskLocalAttributes(input, lexemes)
      : { masked: input, attributes: new Map() };
  let nodes = 0;
  const tree = lua.parse(masked, {
    ...options,
    wait: false,
    onCreateNode: () => {
      if (++nodes > maxNodes) throw Error("AST node budget exceeded");
    },
  });
  if (tokens.length + tree.comments.length > maxTokens)
    throw Error("Token and comment budget exceeded");
  for (const comment of tree.comments) {
    const span = location(comment);
    const raw = source.slice(span.start, Math.min(span.end, span.start + 256));
    tokens.push({
      type: "Comment",
      raw: display(raw),
      ...span,
      previewTruncated: span.end - span.start > raw.length,
    });
  }
  tokens.sort((a, b) => a.start - b.start);
  for (const [index, token] of tokens.entries()) token.id = "tok" + index;
  return { tree, attributes };
}

function flatten(tree, autoDialect) {
  const rows = new Map(),
    items = [];
  const work = [
    { node: tree, parent: null, parentType: null, role: "root", depth: 0 },
  ];
  let hasGoto = false;
  while (work.length > 0) {
    const { node, parent, parentType, role, depth } = work.pop();
    if (depth > maxDepth) throw Error("AST depth budget exceeded");
    const row = {
      id: "n" + items.length,
      type: node.type,
      parent,
      parentType,
      role,
      ...location(node),
    };
    for (const key of ["name", "operator", "indexer", "isLocal"])
      if (node[key] !== undefined)
        row[key] = key === "name" ? display(node[key]) : node[key];
    // In 5.1 the backslash preceding x, z or u is discarded. Newer
    // dialects assign meanings to those escapes. Keep the spelling as evidence.
    if (autoDialect && node.type === "StringLiteral" && !node.raw.startsWith("[")) {
      const escapes = node.raw.match(/\\[\s\S]/g) ?? [];
      if (escapes.some((escape) => ["x", "z", "u"].includes(escape[1]))) {
        node.dialectDependent = true;
        row.dialectDependent = true;
      }
    }
    if (node.type === "StringLiteral" && node.raw.startsWith("[")) {
      // Lua normalizes interior long-bracket newlines. The parser preserves raw bytes.
      node.value = node.value.replace(/\r\n|\n\r|\r/g, "\n");
    }
    if (typeof node.raw === "string") {
      row.raw = display(node.raw.slice(0, 256));
      row.rawPreviewTruncated = node.raw.length > 256;
    }
    if (
      "value" in node &&
      (node.value === null ||
        typeof node.value === "boolean" ||
        typeof node.value === "number")
    ) {
      row.value =
        Number.isFinite(node.value) || typeof node.value !== "number"
          ? node.value
          : null;
    }
    if (typeof node.value === "string")
      row.value = display(node.value.slice(0, 256));
    hasGoto ||= ["GotoStatement", "LabelStatement"].includes(node.type);
    rows.set(node, row);
    items.push({ node, row });
    for (const [edge, child] of children(node).reverse()) {
      work.push({
        node: child,
        parent: row.id,
        parentType: row.type,
        role: edge,
        depth: depth + 1,
      });
    }
  }
  return { rows, items, hasGoto };
}

function dispatchCandidates(items) {
  const candidates = [];
  for (const { node, row } of items) {
    if (!["WhileStatement", "RepeatStatement"].includes(node.type)) continue;
    for (const child of node.body) {
      if (child.type !== "IfStatement") continue;
      const tests = child.clauses
        .map((clause) => clause.condition)
        .filter(Boolean);
      if (
        tests.length < 4 ||
        !tests.every(
          (test) =>
            test.type === "BinaryExpression" &&
            test.operator === "==" &&
            test.left.type === "Identifier" &&
            ["NumericLiteral", "StringLiteral"].includes(test.right.type) &&
            test.left.name === tests[0].left.name,
        )
      )
        continue;
      candidates.push({
        function: row.function,
        node: row.id,
        selector: display(tests[0].left.name),
        alternatives: tests.length,
        confidence: "syntactic candidate",
        ...location(child),
      });
    }
  }
  return candidates;
}

function diagnostic(error, dialect) {
  const message =
    error instanceof RangeError
      ? "Parser nesting limit exceeded"
      : error.message.slice(0, 512);
  return {
    severity: "error",
    kind: "source",
    dialect,
    message,
    line: error.line ?? null,
    column: error.column ?? null,
  };
}

// PUC Lua 5.1 interns numbers using numeric equality. Where its compiler
// creates -0, changing even dead constants can change which zero is retained.
// Inspect the complete chunk, including expressions later removed by edits.
function mayPoolNegativeZero(tree) {
  let risk = false;
  const numbers = new WeakMap();
  function visit(node) {
    if (risk) return;
    for (const [, child] of children(node)) visit(child);
    let value;
    if (node.type === "NumericLiteral") value = node.value;
    else if (node.type === "LogicalExpression") {
      // The 5.1 compiler can forward the right operand as a numeral.
      value = numbers.get(node.right);
    } else if (node.type === "UnaryExpression" && node.operator === "-") {
      const argument = numbers.get(node.argument);
      if (argument !== undefined) value = -argument;
    } else if (node.type === "BinaryExpression") {
      const a = numbers.get(node.left), b = numbers.get(node.right);
      if (a === undefined || b === undefined) return;
      switch (node.operator) {
        case "+": value = a + b; break;
        case "-": value = a - b; break;
        case "*": value = a * b; break;
        case "/": if (b !== 0) value = a / b; break;
        // Platform math-library folding is outside this binary64 check.
        case "^": case "%": risk = true; break;
      }
    }
    if (typeof value === "number" && !Number.isNaN(value)) {
      numbers.set(node, value);
      if (Object.is(value, -0)) risk = true;
    }
  }
  visit(tree);
  return risk;
}

export function analyzeSource(bytes, { version = "auto", syntaxOnly = false } = {}) {
  if (!Buffer.isBuffer(bytes)) throw Error("Expected Lua source bytes");
  if (bytes.length > maxBytes)
    throw Error("Lua source budget exceeded (512 KiB)");
  if (!["auto", ...profiles].includes(version))
    throw Error("Unknown Lua source dialect");
  const source = bytes.toString("latin1");
  const rejectedProfiles = [];
  const info = {
    kind: "source",
    version: version === "auto" ? null : version,
    parser: "luaparse 0.3.1",
    parserDialect: null,
    offsetUnit: "byte",
    lines: "one-based",
    columns: "one-based bytes",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    limitations: [
      "Static syntax and lexical evidence only. Dynamic lookup, runtime calls and coroutine effects remain unresolved.",
      "Lua 5.4 shares the 5.3 grammar profile and recognizes local attributes.",
      "UTF-8 display replaces invalid bytes. String constants carry a byte preview.",
      "Simplification models ordinary value and control flow. Allocation timing, finalization and debug hook behavior are outside the model.",
    ],
  };
  const choices = version === "auto" ? ["5.4", "5.1", "LuaJIT"] : [version];
  let tokens = [];
  for (const dialect of choices) {
    tokens = [];
    try {
      const { tree, attributes } = parseSource(source, dialect, tokens);
      const diagnostics = [];
      const { rows, items, hasGoto } = flatten(tree, version === "auto");
      const semantic = inspectScopes(tree, rows, dialect, attributes);
      const ambiguousEscapes = items.some(({ row }) => row.dialectDependent);
      if (ambiguousEscapes) {
        diagnostics.push({
          severity: "warning", kind: "dialect",
          message: "String escapes have different meanings across Lua versions. String previews use the selected parser dialect. Choose the source version to enable simplification.",
        });
      }
      if (hasGoto) {
        diagnostics.push({
          severity: "warning",
          kind: "control-flow",
          message:
            "Goto destinations are not linked. Reachability is withheld for functions with goto.",
        });
      }
      if (attributes.size) {
        diagnostics.push({
          severity: "warning",
          kind: "dialect",
          message:
            "Local attributes are recorded. To-be-closed cleanup paths and const-assignment errors are not modeled.",
        });
      }
      let edited = ambiguousEscapes || syntaxOnly
        ? { source, transformations: [] }
        : simplify(source, items, rows, semantic.bindings, hasGoto);
      if (edited.transformations.length > 0) {
        try {
          // A second static parse detects token-boundary or grammar changes.
          const candidate = parseSource(edited.source, dialect, []).tree;
          if ((version === "auto" || version === "5.1") &&
              (mayPoolNegativeZero(tree) || mayPoolNegativeZero(candidate))) {
            edited = { source, transformations: [] };
            diagnostics.push({
              severity: "warning",
              kind: "simplify",
              message: "Edits withheld because Lua 5.1 interns signed zeros together and the sign of a compiled numeric constant cannot be preserved with confidence.",
            });
          }
        } catch {
          edited = { source, transformations: [] };
          diagnostics.push({
            severity: "warning",
            kind: "simplify",
            message:
              "Static edits were withheld after a syntax check of the reconstructed source.",
          });
        }
      }
      return {
        info: {
          ...info,
          parserDialect: dialect,
          attemptedDialects: [
            ...rejectedProfiles.map((attempt) => attempt.dialect),
            dialect,
          ],
          status: diagnostics.length ? "partial" : "parsed",
        },
        tokens,
        ast: items.map(({ row }) => row),
        ...semantic,
        relations: sourceRelations(items, rows, semantic),
        diagnostics,
        originalSource: display(source),
        simplifiedSource: display(edited.source),
        transformations: edited.transformations,
        dispatchCandidates: dispatchCandidates(items),
      };
    } catch (error) {
      if (
        !(error instanceof SyntaxError || error instanceof RangeError) &&
        !/budget|attribute|Multiple <close>/.test(error.message)
      )
        throw error;
      rejectedProfiles.push(diagnostic(error, dialect));
    }
  }
  return {
    info: { ...info, status: "unparsed" },
    tokens,
    ast: [],
    functions: [],
    constants: [],
    xrefs: [],
    callGraph: [],
    bindings: [],
    dispatchCandidates: [],
    diagnostics: rejectedProfiles,
    originalSource: display(source),
    simplifiedSource: display(source),
    transformations: [],
  };
}
