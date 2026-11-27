import { PythonBytecodeError, readPyc } from "./marshal.mjs";
import { analyzeCode } from "./instructions.mjs";
import { liftStraightLine } from "./lift.mjs";

const excerpt = (value, size = 256) =>
  value.length <= size ? value : value.slice(0, size) + "\u2026";

function constantSummary(node, ids) {
  const common = { kind: node.kind, fileOffset: node.offset };
  if (node.kind === "code") {
    return {
      ...common,
      codeFunctionId: ids.get(node),
      name: excerpt(node.name),
    };
  }
  if (node.kind === "bytes") {
    return {
      ...common,
      length: node.value.length,
      hexPreview: node.value.subarray(0, 128).toString("hex"),
      truncated: node.value.length > 128,
    };
  }
  if (node.kind === "string" || node.kind === "integer") {
    return {
      ...common,
      length: node.value.length,
      value: excerpt(node.value),
      truncated: node.value.length > 256,
    };
  }
  if (Array.isArray(node.value)) {
    return {
      ...common,
      items: node.value.length,
      itemKinds: node.value
        .slice(0, 16)
        .map((item) => (Array.isArray(item) ? "key-value" : item.kind)),
      truncated: node.value.length > 16,
    };
  }
  return { ...common, value: node.value };
}

function gatherFunctions(root) {
  const ids = new Map();
  const entries = [];
  function add(code, parent) {
    if (ids.has(code)) return;
    if (entries.length >= 1024)
      throw new PythonBytecodeError(
        "exceeds the code-object budget",
        code.offset,
      );
    const id = "f" + entries.length;
    const qualification =
      parent && parent.code.name !== "<module>"
        ? parent.qualifiedName + ".<locals>." + code.name
        : code.name;
    const qualifiedName = excerpt(code.qualifiedName ?? qualification);
    ids.set(code, id);
    const record = { id, code, parent: parent?.id ?? null, qualifiedName };
    entries.push(record);
    for (const child of code.constants)
      if (child.kind === "code") add(child, record);
  }
  add(root, null);
  return { ids, entries };
}

/**
 * Decode supported CPython .pyc files as read-only data.
 * This parser never imports or runs the analyzed module.
 */
export function analyzePython(input) {
  const { header, version, root } = readPyc(input);
  const { ids, entries } = gatherFunctions(root);
  const constants = [];
  const functions = [];
  const diagnostics = [];
  const budget = { instructions: 0, identifiers: 0 };
  for (const { id, code, parent, qualifiedName } of entries) {
    if (constants.length + code.constants.length > 12000)
      throw new PythonBytecodeError(
        "exceeds the constant table budget",
        code.offset,
      );
    budget.identifiers +=
      code.names.length +
      code.locals.length +
      code.freeVariables.length +
      code.cellVariables.length;
    if (budget.identifiers > 16000)
      throw new PythonBytecodeError(
        "exceeds the identifier table budget",
        code.offset,
      );
    const constantRefs = code.constants.map((constant, slot) => {
      const ref = "k" + constants.length;
      constants.push({
        id: ref,
        functionId: id,
        slot,
        ...constantSummary(constant, ids),
      });
      return ref;
    });
    const decoded = analyzeCode(code, constantRefs, version, budget);
    const { instructions, cfg, exceptions } = decoded;
    for (const row of instructions)
      if (typeof row.operand === "string") row.operand = excerpt(row.operand);
    diagnostics.push(
      ...decoded.diagnostics.map((row) => ({ ...row, functionId: id })),
    );
    functions.push({
      id,
      name: excerpt(code.name),
      qualifiedName,
      qualifiedNameSource:
        code.qualifiedName === null ? "structural" : "recorded",
      parent,
      offset: code.offset,
      fileOffset: code.code.dataOffset,
      bytecodeLength: code.code.value.length,
      firstLine: code.firstLine,
      filename: excerpt(code.filename, 512),
      flags: code.flags,
      stackSize: code.stackSize,
      signature: {
        positional: code.positionalArguments,
        positionalOnly: code.positionalOnlyArguments,
        keywordOnly: code.keywordOnlyArguments,
        varargs: Boolean(code.flags & 4),
        keywords: Boolean(code.flags & 8),
      },
      variables: {
        locals: code.locals.map((value) => excerpt(value)),
        free: code.freeVariables.map((value) => excerpt(value)),
        cells: code.cellVariables.map((value) => excerpt(value)),
      },
      constants: constantRefs,
      names: code.names.map((value) => excerpt(value)),
      instructions,
      cfg,
      exceptions,
      pseudocode: liftStraightLine(code, instructions, cfg),
    });
  }
  return {
    info: {
      kind: "python",
      status: functions.some((fn) => fn.cfg.status !== "decoded")
        ? "partial"
        : "analyzed",
      version,
      runtime: "CPython",
      header,
      functions: functions.length,
      instructions: budget.instructions,
    },
    functions,
    constants,
    diagnostics,
    limitations: [
      "Deserialized data only. No module execution or host imports from the analyzed program.",
      "Control flow describes decoded targets and fall-throughs. Exception and generator edges are potential.",
      "Legacy exception setup is recorded by instruction. Python 3.9 handler ranges are not reconstructed.",
      "Stack pseudocode is limited to a small straight-line subset. Dynamic dispatch and method targets are unresolved.",
    ],
  };
}
