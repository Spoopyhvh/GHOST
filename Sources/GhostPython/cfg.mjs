import { PythonBytecodeError } from "./marshal.mjs";

const hex = (number) => "0x" + number.toString(16);

class TableReader {
  constructor(record) {
    this.bytes = record.value;
    this.base = record.dataOffset;
    this.offset = 0;
  }

  fail(message) {
    throw new PythonBytecodeError(message, this.base + this.offset);
  }

  next() {
    if (this.offset === this.bytes.length)
      this.fail("has a truncated metadata table");
    return this.bytes[this.offset++];
  }

  field() {
    const value = this.next();
    if (value & 128) this.fail("has an unexpected table entry marker");
    return value;
  }

  varint(littleEndian, leading = this.field()) {
    let byte = leading;
    let value = byte & 63;
    for (let group = 1; byte & 64; group++) {
      if (group >= 5) this.fail("exceeds the metadata varint limit");
      byte = this.field();
      if (littleEndian) value += (byte & 63) * 64 ** group;
      else value = value * 64 + (byte & 63);
    }
    return value;
  }

  get done() {
    return this.offset === this.bytes.length;
  }
}

function lineLocations39(code) {
  const reader = new TableReader(code.lineTable);
  let pc = 0,
    line = code.firstLine;
  const changes = new Map([[pc, line]]);
  while (!reader.done) {
    pc += reader.next();
    const delta = reader.next();
    line += delta >= 128 ? delta - 256 : delta;
    if (pc > code.code.value.length || line < 0)
      reader.fail("has an invalid line delta");
    changes.set(pc, line);
  }
  const records = [];
  for (
    let offset = 0, current = code.firstLine;
    offset < code.code.value.length;
    offset += 2
  ) {
    if (changes.has(offset)) current = changes.get(offset);
    records.push({ line: current });
  }
  return records;
}

function lineLocations311(code) {
  const reader = new TableReader(code.lineTable);
  let line = code.firstLine;
  const records = [];
  while (!reader.done) {
    const marker = reader.next();
    if (!(marker & 128)) reader.fail("has a missing location entry marker");
    const length = (marker & 7) + 1;
    const kind = (marker >> 3) & 15;
    let endLine = null,
      startColumn = null,
      endColumn = null;
    if (kind < 10) {
      const packed = reader.field();
      startColumn = kind * 8 + (packed >> 4);
      endColumn = startColumn + (packed & 15);
      endLine = line;
    } else if (kind < 13) {
      line += kind - 10;
      startColumn = reader.field();
      endColumn = reader.field();
      endLine = line;
    } else if (kind < 15) {
      const delta = reader.varint(true);
      line += delta & 1 ? -(delta >> 1) : delta >> 1;
      endLine = line;
      if (kind === 14) {
        endLine += reader.varint(true);
        startColumn = reader.varint(true) - 1;
        endColumn = reader.varint(true) - 1;
        if (startColumn < 0) startColumn = null;
        if (endColumn < 0) endColumn = null;
      }
    }
    if (line < 0 || records.length + length > code.code.value.length / 2)
      reader.fail("has an invalid instruction location");
    for (let i = 0; i < length; i++)
      records.push({
        line: kind === 15 ? null : line,
        endLine,
        startColumn,
        endColumn,
      });
  }
  if (records.length !== code.code.value.length / 2)
    reader.fail("has an incomplete location table");
  return records;
}

export function sourceLocations(code, version) {
  return version === "3.11" ? lineLocations311(code) : lineLocations39(code);
}

export function exceptionHandlers(code, boundaries) {
  if (!code.exceptionTable) return [];
  const reader = new TableReader(code.exceptionTable);
  const output = [];
  while (!reader.done) {
    if (output.length >= 512) reader.fail("exceeds the exception region limit");
    const marker = reader.next();
    if (!(marker & 128)) reader.fail("has a missing exception entry marker");
    const start = reader.varint(false, marker) * 2;
    const end = start + reader.varint(false) * 2;
    const handler = reader.varint(false) * 2;
    const flags = reader.varint(false);
    const stackDepth = flags >> 1;
    if (
      !boundaries.has(start) ||
      !boundaries.has(end) ||
      !boundaries.has(handler) ||
      handler >= code.code.value.length ||
      end <= start ||
      stackDepth > code.stackSize
    )
      reader.fail(
        "has an invalid exception protected range, handler or stack depth",
      );
    output.push({
      start,
      end,
      handler,
      stackDepth,
      preservesLastInstruction: Boolean(flags & 1),
    });
  }
  return output;
}

function flowEdges(instruction, next) {
  const lines = [];
  if (
    instruction.targetOffset !== undefined &&
    (instruction.flow === "jump" || instruction.flow === "conditional")
  ) {
    lines.push({ target: instruction.targetOffset, kind: "branch" });
  }
  if (next !== undefined) {
    if (instruction.flow === "suspend")
      lines.push({ target: next, kind: "resume", confidence: "possible" });
    else if (
      !["return", "raise", "jump", "unresolved"].includes(instruction.flow)
    )
      lines.push({ target: next, kind: "fall-through" });
  }
  return lines;
}

export function buildCFG(instructions, handlers) {
  const executable = instructions.filter((row) => !row.cache);
  if (executable.length === 0)
    return { status: "unavailable", entry: null, nodes: [], edges: [] };
  const heads = new Set([executable[0].offset]);
  for (let i = 0; i < executable.length; i++) {
    const instruction = executable[i];
    if (instruction.targetOffset !== undefined)
      heads.add(instruction.targetOffset);
    if (
      !["normal", "handler-setup"].includes(instruction.flow) &&
      executable[i + 1]
    )
      heads.add(executable[i + 1].offset);
  }
  for (const handler of handlers) {
    heads.add(handler.start);
    heads.add(handler.end);
    heads.add(handler.handler);
  }
  const nodes = [];
  const instructionBlock = new Map();
  for (const instruction of executable) {
    if (heads.has(instruction.offset))
      nodes.push({
        id: "b" + nodes.length,
        offset: instruction.offset,
        address: hex(instruction.offset),
        fileOffset: instruction.fileOffset,
        firstInstruction: instruction.index,
        reachable: false,
      });
    instructionBlock.set(instruction.offset, nodes.at(-1));
    nodes.at(-1).lastInstruction = instruction.index;
  }
  const edges = [];
  const edgeKeys = new Set();
  let limitReached = false;
  function edge(from, to, kind, confidence = "decoded") {
    const key = [from, to, kind].join("/");
    if (edgeKeys.has(key)) return;
    if (edges.length >= 16384) {
      limitReached = true;
      return;
    }
    edgeKeys.add(key);
    edges.push({ from, to, kind, confidence });
  }
  for (let i = 0; i < nodes.length; i++) {
    const block = nodes[i];
    const instruction = instructions[block.lastInstruction];
    for (const path of flowEdges(instruction, nodes[i + 1]?.offset))
      edge(
        block.id,
        instructionBlock.get(path.target).id,
        path.kind,
        path.confidence,
      );
    for (const handler of handlers)
      if (block.offset >= handler.start && block.offset < handler.end)
        edge(
          block.id,
          instructionBlock.get(handler.handler).id,
          "exception",
          "possible",
        );
  }
  const outgoing = new Map();
  for (const edge of edges) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge.to);
  }
  const seen = new Set([nodes[0].id]);
  const pending = [nodes[0].id];
  while (pending.length) {
    for (const next of outgoing.get(pending.pop()) ?? []) {
      if (seen.has(next)) continue;
      pending.push(next);
      seen.add(next);
    }
  }
  for (const node of nodes) node.reachable = seen.has(node.id);
  const incomplete =
    limitReached ||
    executable.some(
      (row) => row.flow === "unresolved" || row.flow === "handler-setup",
    );
  return {
    status: incomplete ? "partial" : "decoded",
    entry: nodes[0].id,
    nodes,
    edges,
    ...(limitReached ? { diagnostic: "CFG edge limit reached" } : {}),
  };
}
