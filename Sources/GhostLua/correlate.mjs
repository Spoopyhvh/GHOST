// Pair a caller-selected source snapshot and a debug-enabled bytecode snapshot.
const sourceKey = (fn) =>
  [fn.line, fn.endLine, fn.parameters.length, fn.vararg].join(":");
const bytecodeKey = (fn) =>
  [fn.range?.startLine, fn.range?.endLine, fn.parameters, fn.variadic].join(
    ":",
  );
const filename = (path) =>
  path
    .split(/[\/\\]/)
    .at(-1)
    .replace(/^@/, "");

function group(array, key) {
  const groups = new Map();
  for (const item of array) {
    const name = key(item);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return groups;
}

export function correlateLuaSource(
  sourceReport,
  bytecodeReport,
  { sourceName = null, functionId = null, offset = 0, limit = 64 } = {},
) {
  const source = sourceReport.lua ?? sourceReport;
  const bytecode = bytecodeReport.lua ?? bytecodeReport;
  if (source.info?.kind !== "source" || bytecode.info?.kind !== "bytecode") {
    throw Error("Choose one Lua source and one Lua bytecode snapshot");
  }
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 256
  ) {
    throw Error(
      "Expected a nonnegative offset and a page limit between 1 and 256",
    );
  }
  if (
    functionId !== null &&
    !bytecode.functions.some((fn) => fn.id === functionId)
  ) {
    throw Error("Unknown bytecode function");
  }
  const result = {
    provenance:
      "Lua compiler debug line table and caller-selected source snapshot",
    sourceSha256: source.info.sha256,
    bytecodeVersion: bytecode.info.version,
    confidence: "line-level candidate",
    limitations: [
      "Debug filenames and line tables are untrusted metadata. Matching declarations and lines cannot prove that the supplied source produced the chunk.",
      "A line can contain multiple expressions. Candidate AST identifiers do not imply instruction-level semantic equivalence.",
      "Each prototype requires a unique declaration at the same line range and arity under its matched parent.",
    ],
    items: [],
    total: 0,
    next: null,
    status: "unavailable",
  };
  const unavailable = (reason) => ({ ...result, reason });
  const bytecodeRoot = bytecode.functions.find(
    (fn) => fn.id === bytecode.info.root,
  );
  const sourceRoot = source.functions.find((fn) => fn.parent === null);
  if (!bytecodeRoot || !sourceRoot || bytecode.info.stripped)
    return unavailable("No debug-enabled prototype and parsed source pair");
  const recordedName =
    typeof bytecodeRoot.source === "string" &&
    bytecodeRoot.source.startsWith("@")
      ? filename(bytecodeRoot.source)
      : null;
  result.recordedName = recordedName;
  result.filenameAgreement =
    sourceName && recordedName ? filename(sourceName) === recordedName : null;
  if (result.filenameAgreement === false)
    return unavailable(
      "Source filename differs from the recorded debug basename",
    );

  const sourceChildren = group(source.functions, (fn) => fn.parent);
  const bytecodeChildren = group(bytecode.functions, (fn) => fn.parent);
  const candidates = new Map([[bytecodeRoot.id, sourceRoot]]);
  const work = [bytecodeRoot.id];
  while (work.length) {
    const parent = work.pop();
    const sourceSiblings = group(
      sourceChildren.get(candidates.get(parent).id) ?? [],
      sourceKey,
    );
    const bytecodeSiblings = group(
      bytecodeChildren.get(parent) ?? [],
      bytecodeKey,
    );
    for (const [key, matches] of bytecodeSiblings) {
      const possible = sourceSiblings.get(key);
      if (matches.length !== 1 || possible?.length !== 1) continue;
      candidates.set(matches[0].id, possible[0]);
      work.push(matches[0].id);
    }
  }
  const lines = source.originalSource.split(/\r\n|\n\r|[\r\n]/);
  const onLine = group(source.ast, (node) => node.function + ":" + node.line);
  result.pairedPrototypes = candidates.size;
  result.unpairedPrototypes = bytecode.functions.length - candidates.size;
  for (const fn of bytecode.functions) {
    const matched = candidates.get(fn.id);
    if (!matched || (functionId !== null && functionId !== fn.id)) continue;
    for (const instruction of fn.instructions) {
      const line = instruction.line;
      const root = fn.id === bytecodeRoot.id;
      if (!Number.isSafeInteger(line) || line < 1 || line > lines.length)
        continue;
      if (!root && (line < matched.line || line > matched.endLine)) continue;
      if (result.total >= offset && result.items.length < limit) {
        const nodes = onLine.get(matched.id + ":" + line) ?? [];
        result.items.push({
          bytecodeFunction: fn.id,
          pc: instruction.pc,
          instructionOffset: instruction.offset,
          opcode: instruction.opcode,
          line,
          sourceFunction: matched.id,
          sourceName: matched.name,
          text: lines[line - 1].slice(0, 256),
          sourceNodes: nodes
            .slice(0, 8)
            .map((node) => ({
              id: node.id,
              type: node.type,
              start: node.start,
              end: node.end,
            })),
          sourceNodeCount: nodes.length,
        });
      }
      result.total++;
    }
  }
  result.next =
    offset + result.items.length < result.total
      ? offset + result.items.length
      : null;
  result.status = result.total ? "candidates" : "unavailable";
  if (!result.total)
    result.reason =
      "No instruction has a usable line record under a paired prototype";
  return result;
}
