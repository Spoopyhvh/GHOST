import { PythonBytecodeError } from "./marshal.mjs";
import { opcodes, comparisonOperators } from "./opcodes.mjs";
import { sourceLocations, exceptionHandlers, buildCFG } from "./cfg.mjs";

const hex = (number) => "0x" + number.toString(16);
const unconditional = new Set([
  "JUMP_FORWARD",
  "JUMP_ABSOLUTE",
  "JUMP_BACKWARD",
  "JUMP_BACKWARD_NO_INTERRUPT",
]);
const conditional = /^(?:FOR_ITER|SEND|JUMP_IF_|POP_JUMP)/;
const suspension = new Set(["RETURN_GENERATOR", "YIELD_VALUE", "YIELD_FROM"]);
const raise = new Set(["RAISE_VARARGS", "RERAISE"]);
const binary311 = [
  "+",
  "&",
  "//",
  "<<",
  "@",
  "*",
  "%",
  "|",
  "**",
  ">>",
  "-",
  "/",
  "^",
  "+=",
  "&=",
  "//=",
  "<<=",
  "@=",
  "*=",
  "%=",
  "|=",
  "**=",
  ">>=",
  "-=",
  "/=",
  "^=",
];

function encodeRow(
  data,
  index,
  offset,
  opcode,
  mnemonic,
  argument,
  location,
  cache = false,
) {
  return {
    index,
    offset,
    address: hex(offset),
    fileOffset: data.dataOffset + offset,
    opcode,
    mnemonic,
    argument,
    ...location,
    ...(cache ? { cache: true } : {}),
  };
}

function tableValue(table, index, row) {
  if (index >= table.length)
    throw new PythonBytecodeError(
      "has an out-of-range operand index",
      row.fileOffset,
    );
  return table[index];
}

function resolve(row, code, constants, version, kind) {
  const name = row.mnemonic;
  if (name === "RETURN_VALUE") row.flow = "return";
  else if (raise.has(name)) row.flow = "raise";
  else if (suspension.has(name)) row.flow = "suspend";
  else row.flow = "normal";

  const argument = row.argument;
  if (kind === "constant") {
    row.operand = tableValue(constants, argument, row);
    row.constantIndex = argument;
  } else if (kind === "name") {
    const index =
      version === "3.11" && name === "LOAD_GLOBAL" ? argument >>> 1 : argument;
    row.operand = tableValue(code.names, index, row);
  } else if (kind === "local") {
    row.operand = tableValue(
      version === "3.11" ? code.localSlots : code.locals,
      argument,
      row,
    );
  } else if (kind === "closure") {
    row.operand = tableValue(code.localSlots, argument, row);
  } else if (kind === "comparison") {
    row.operand = tableValue(comparisonOperators[version], argument, row);
  } else if (name === "BINARY_OP") {
    row.operand = tableValue(binary311, argument, row);
  } else if (kind === "relative" || kind === "absolute") {
    const delta = argument * (version === "3.11" ? 2 : 1);
    const sign = name.includes("JUMP_BACKWARD") ? -1 : 1;
    const target = kind === "relative" ? row.offset + 2 + sign * delta : delta;
    row.targetOffset = target;
    row.target = hex(target);
    if (unconditional.has(name)) row.flow = "jump";
    else if (conditional.test(name)) row.flow = "conditional";
    else if (name.startsWith("SETUP_")) row.flow = "handler-setup";
    else row.flow = "unresolved";
  }
}

export function analyzeCode(code, constants, version, budget) {
  const data = code.code;
  const bytes = data.value;
  const diagnostics = [];
  if (bytes.length % 2 !== 0 || bytes.length === 0)
    throw new PythonBytecodeError(
      "has an invalid wordcode length",
      data.dataOffset,
    );
  budget.instructions += bytes.length / 2;
  if (budget.instructions > 16000)
    throw new PythonBytecodeError(
      "exceeds the instruction budget",
      data.dataOffset,
    );
  const locations = sourceLocations(code, version);
  const boundaries = new Set([bytes.length]);
  const instructions = [];
  let prefix = 0,
    prefixCount = 0,
    caches = 0;
  for (let offset = 0; offset < bytes.length; offset += 2) {
    const [opcode, low] = [bytes[offset], bytes[offset + 1]];
    const index = instructions.length;
    const location = locations[offset / 2];
    if (caches > 0) {
      instructions.push(
        encodeRow(data, index, offset, opcode, "CACHE", null, location, true),
      );
      caches--;
      continue;
    }
    if (prefixCount === 0) boundaries.add(offset);
    const entry = opcodes[version][opcode];
    if (!entry || (entry[0] === "CACHE" && version === "3.11")) {
      const record = encodeRow(
        data,
        index,
        offset,
        opcode,
        "UNKNOWN",
        low,
        location,
      );
      record.flow = "unresolved";
      instructions.push(record);
      if (diagnostics.length < 64)
        diagnostics.push({
          offset: record.fileOffset,
          message: "Unknown or misplaced wordcode opcode",
        });
      prefix = 0;
      prefixCount = 0;
      continue;
    }
    const [mnemonic, kind, addedCaches = 0] = entry;
    if (prefixCount && !kind)
      throw new PythonBytecodeError(
        "has EXTENDED_ARG before an argumentless opcode",
        data.dataOffset + offset,
      );
    const argument = kind ? prefix * 256 + low : null;
    const row = encodeRow(
      data,
      index,
      offset,
      opcode,
      mnemonic,
      argument,
      location,
    );
    resolve(row, code, constants, version, kind);
    instructions.push(row);
    caches = addedCaches;
    if (mnemonic === "EXTENDED_ARG") {
      if (++prefixCount > 3)
        throw new PythonBytecodeError(
          "exceeds the EXTENDED_ARG chain budget",
          row.fileOffset,
        );
      prefix = argument;
    } else {
      prefix = 0;
      prefixCount = 0;
    }
  }
  if (prefixCount || caches)
    throw new PythonBytecodeError(
      "has a truncated instruction argument or inline cache",
      data.dataOffset + bytes.length,
    );
  for (const row of instructions) {
    if (
      row.targetOffset !== undefined &&
      (!boundaries.has(row.targetOffset) || row.targetOffset === bytes.length)
    )
      throw new PythonBytecodeError(
        "has a branch outside instruction boundaries",
        row.fileOffset,
      );
  }
  const exceptions = exceptionHandlers(code, boundaries);
  const cfg = buildCFG(instructions, exceptions);
  if (cfg.diagnostic)
    diagnostics.push({ offset: data.dataOffset, message: cfg.diagnostic });
  return { instructions, cfg, exceptions, diagnostics };
}
