import { Reader, UnsupportedWasm, readValueType } from "./reader.mjs";
import { readBody, readInstruction } from "./instructions.mjs";
import { liftStraightLine } from "./lift.mjs";

const header = Buffer.from("0061736d01000000", "hex");
const sectionsById = [
  "custom",
  "type",
  "import",
  "function",
  "table",
  "memory",
  "global",
  "export",
  "start",
  "element",
  "code",
  "data",
  "data-count",
  "tag",
];
const order = [1, 2, 3, 4, 5, 13, 6, 7, 8, 9, 12, 10, 11];
const externalKinds = ["function", "table", "memory", "global", "tag"];

// Tool-conventions relocation kinds 0 through 10. Read the byte ranges only:
// symbol resolution and relocation application belong to the linker.
function readCodeRelocations(reader, target, budget) {
  return reader.vec(budget, r => {
    const kind = r.byte();
    if (kind > 10) r.unsupported("unsupported code relocation kind " + kind);
    const offset = r.u32();
    r.u32(); // Symbol or type index.
    if ([3, 4, 5, 8, 9].includes(kind)) r.leb(32, true);
    const size = [2, 5, 8, 9].includes(kind) ? 4 : 5;
    if (offset + size > target.size) r.fail("code relocation exceeds its target section");
    return { start: target.payloadOffset + offset, end: target.payloadOffset + offset + size };
  });
}

export function isWasm(bytes) {
  return Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(4, bytes.byteLength),
  ).equals(header.subarray(0, 4));
}

function limits(reader, memory) {
  const flags = reader.byte();
  if (flags !== 0 && flags !== 1 && !(memory && flags === 3))
    reader.unsupported(
      "memory or table limits are outside the supported profile",
    );
  const minimum = reader.u32();
  const maximum = flags & 1 ? reader.u32() : null;
  if (maximum !== null && maximum < minimum)
    reader.fail("maximum below minimum");
  return { minimum, maximum, shared: Boolean(flags & 2) };
}

function tableType(reader) {
  const elementType = readValueType(reader);
  if (!["funcref", "externref"].includes(elementType))
    reader.fail("expected table reference type");
  return { elementType, ...limits(reader, false) };
}

function globalType(reader) {
  const type = readValueType(reader);
  const mutability = reader.byte();
  if (mutability > 1) reader.fail("invalid global mutability");
  return { type, mutable: Boolean(mutability) };
}

function tagType(reader) {
  const attribute = reader.byte();
  if (attribute !== 0) reader.unsupported("unknown tag attribute");
  return { typeIndex: reader.u32() };
}

function importDescriptor(reader, kind) {
  if (kind === "function") return { typeIndex: reader.u32() };
  if (kind === "table") return tableType(reader);
  if (kind === "memory") return limits(reader, true);
  if (kind === "global") return globalType(reader);
  if (kind === "tag") return tagType(reader);
  reader.unsupported("unknown import kind");
}

function global(reader, index) {
  const offset = reader.pos;
  const descriptor = globalType(reader);
  const initializer = readInstruction(reader, 0);
  if (
    ![
      "i32.const",
      "i64.const",
      "f32.const",
      "f64.const",
      "global.get",
      "ref.null",
      "ref.func",
    ].includes(initializer.mnemonic) ||
    reader.byte() !== 0x0b
  )
    reader.unsupported(
      "global initializer expression is outside the supported profile",
      offset,
    );
  return { index, offset, ...descriptor, initializer };
}

function reachableAddresses(entry, edges) {
  const outgoing = new Map();
  for (const { from, to } of edges) {
    if (to === "exit") continue;
    if (!outgoing.has(from)) outgoing.set(from, []);
    outgoing.get(from).push(to);
  }
  const reached = new Set([entry]);
  const work = [entry];
  for (let i = 0; i < work.length; i++) {
    for (const address of outgoing.get(work[i]) ?? []) {
      if (reached.has(address)) continue;
      reached.add(address);
      work.push(address);
    }
  }
  return reached;
}

function parseFunction(reader, index, typeIndex, signature, budget) {
  const offset = reader.pos;
  const body = reader.sub(reader.u32());
  const report = {
    id: "f" + index,
    index,
    typeIndex,
    signature,
    imported: false,
    offset,
    address: "0x" + body.pos.toString(16),
    endOffset: body.end,
    locals: [],
    instructions: [],
    cfg: { status: "unavailable", nodes: [], edges: [] },
    status: "decoded",
    diagnostics: [],
    pseudocode: { status: "unavailable", lines: [] },
  };
  try {
    report.locals = body.vec(4096, (r) => ({
      count: r.u32(),
      type: readValueType(r),
    }));
    const localCount =
      signature.params.length +
      report.locals.reduce((sum, row) => sum + row.count, 0);
    if (localCount > 32768)
      body.unsupported("local register count exceeds analysis budget");
    const edges = readBody(body, report.instructions, budget);
    for (const instruction of report.instructions) {
      if (
        instruction.mnemonic.startsWith("local.") &&
        instruction.operands[0] >= localCount
      )
        body.fail("invalid local index", instruction.offset);
    }
    const entry = report.instructions[0].address;
    const reachable = reachableAddresses(entry, edges);
    report.cfg = {
      status: "decoded-structure",
      entry,
      nodes: report.instructions.map(({ index, address, mnemonic }) => ({
        index,
        address,
        mnemonic,
        reachable: reachable.has(address),
      })),
      edges,
    };
    report.pseudocode = liftStraightLine(report);
  } catch (error) {
    if (!(error instanceof UnsupportedWasm)) throw error;
    report.status = "partial";
    report.diagnostics.push({ offset: error.offset, message: error.message });
  }
  return report;
}

export function analyzeWasm(input) {
  if (!(input instanceof Uint8Array))
    throw Error("Wasm analysis expects bytes");
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length > 2 * 1024 * 1024)
    throw Error("Wasm analysis limit is 2 MiB");
  if (!isWasm(bytes) || bytes.length < header.length)
    throw Error("Malformed Wasm header");
  if (!bytes.subarray(0, header.length).equals(header))
    throw Error("Unsupported WebAssembly binary version");

  const reader = new Reader(bytes, 8);
  const report = {
    info: {
      kind: "wasm",
      version: 1,
      status: "analyzed",
      provenance: "WebAssembly static binary encoding",
      limitations: [
        "Function bodies are decoded structurally. This is not a complete WebAssembly validator.",
        "Stack effects are local to known instructions. Indirect runtime targets and full stack typing are unresolved.",
        "Data, elements, custom payloads and unsupported proposals are not reconstructed.",
      ],
    },
    sections: [],
    types: [],
    imports: [],
    exports: [],
    functions: [],
    tables: [],
    memories: [],
    globals: [],
    tags: [],
    diagnostics: [],
    start: null,
  };
  const budget = { instructions: 0, labels: 0 };
  let functions = [];
  let lastOrder = -1;
  let codePresent = false;
  let scanTruncated = false;
  let linkingObject = false;
  let unknownCodeRelocations = false;
  const codeRelocations = [];
  const unavailable = new Set();
  const imported = new Map(externalKinds.map((kind) => [kind, 0]));
  const globalIndex = (kind, local) =>
    unavailable.has(2) ? null : local + imported.get(kind);
  while (reader.pos < reader.end) {
    const offset = reader.pos;
    const id = reader.byte();
    const size = reader.u32();
    const section = reader.sub(size);
    const description = {
      id,
      name: sectionsById[id] ?? "unknown",
      offset,
      payloadOffset: section.pos,
      size,
      status: "decoded",
    };
    if (report.sections.length >= 256) {
      scanTruncated = true;
      report.diagnostics.push({
        offset,
        message: "Section count exceeds analysis budget",
      });
      break;
    }
    report.sections.push(description);
    try {
      const rank = order.indexOf(id);
      if (id !== 0 && rank !== -1) {
        if (rank <= lastOrder)
          reader.fail("duplicate or out-of-order section", offset);
        lastOrder = rank;
      }
      switch (id) {
        case 0:
          description.customName = section.name();
          description.status = "metadata-only";
          if (description.customName === "linking") linkingObject = true;
          if (description.customName === "reloc.CODE" && !linkingObject)
            unknownCodeRelocations = true;
          if (linkingObject && description.customName.startsWith("reloc.")) {
            const sectionIndex = section.u32();
            const target = report.sections[sectionIndex];
            if (!target || sectionIndex >= report.sections.length - 1)
              section.fail("invalid relocation target section index");
            if (target.id === 10) {
              try {
                codeRelocations.push(...readCodeRelocations(section, target, 8192 - codeRelocations.length));
                section.done();
                description.status = "decoded-ranges";
              } catch (error) {
                if (error instanceof UnsupportedWasm) unknownCodeRelocations = true;
                throw error;
              }
            }
          }
          continue;
        case 1:
          report.types = section.vec(2048, (r, index) => {
            const offset = r.pos;
            if (r.byte() !== 0x60)
              r.unsupported(
                "recursive, reference or GC type is outside the supported profile",
                offset,
              );
            return {
              index,
              offset,
              params: r.vec(128, readValueType),
              results: r.vec(32, readValueType),
            };
          });
          break;
        case 2: {
          const counts = new Map(imported);
          report.imports = section.vec(4096, (r) => {
            const offset = r.pos;
            const module = r.name(),
              name = r.name(),
              kind = externalKinds[r.byte()];
            const descriptor = importDescriptor(r, kind);
            const index = counts.get(kind);
            counts.set(kind, index + 1);
            if (
              (kind === "function" || kind === "tag") &&
              !unavailable.has(1) &&
              descriptor.typeIndex >= report.types.length
            )
              r.fail("invalid imported type index", offset);
            return { module, name, kind, index, offset, ...descriptor };
          });
          for (const [kind, count] of counts) imported.set(kind, count);
          break;
        }
        case 3:
          functions = section.vec(4096, (r) => {
            const index = r.u32();
            if (!unavailable.has(1) && index >= report.types.length)
              r.fail("invalid declared function type index");
            return index;
          });
          break;
        case 4:
          report.tables = section.vec(256, (r, index) => ({
            index: globalIndex("table", index),
            offset: r.pos,
            ...tableType(r),
          }));
          break;
        case 5:
          report.memories = section.vec(256, (r, index) => ({
            index: globalIndex("memory", index),
            offset: r.pos,
            ...limits(r, true),
          }));
          break;
        case 6:
          report.globals = section.vec(4096, (r, index) =>
            global(r, globalIndex("global", index)),
          );
          break;
        case 7: {
          const names = new Set();
          report.exports = section.vec(4096, (r) => {
            const offset = r.pos;
            const name = r.name(),
              kind = externalKinds[r.byte()];
            if (!kind) r.unsupported("unknown export kind");
            if (names.has(name)) r.fail("duplicate export name", offset);
            names.add(name);
            return { name, kind, index: r.u32(), offset };
          });
          break;
        }
        case 8:
          report.start = section.u32();
          break;
        case 10: {
          codePresent = true;
          if ([1, 2, 3].some((item) => unavailable.has(item)))
            section.unsupported(
              "cannot resolve function signatures or indices after an unsupported dependency",
            );
          const local = section.vec(4096, (r, i) => {
            if (functions[i] === undefined)
              r.fail("more bodies than function declarations");
            return parseFunction(
              r,
              i + imported.get("function"),
              functions[i],
              report.types[functions[i]],
              budget,
            );
          });
          if (local.length !== functions.length)
            section.fail("function and code counts disagree");
          report.functions = local;
          break;
        }
        case 12:
          report.dataCount = section.u32();
          break;
        case 13:
          report.tags = section.vec(256, (r, index) => ({
            index: globalIndex("tag", index),
            offset: r.pos,
            ...tagType(r),
          }));
          break;
        default:
          section.unsupported(
            "section payload is outside the supported profile",
          );
      }
      section.done();
    } catch (error) {
      if (!(error instanceof UnsupportedWasm)) throw error;
      unavailable.add(id);
      description.status = "unsupported";
      report.diagnostics.push({
        section: id,
        offset: error.offset,
        message: error.message,
      });
    }
  }
  if (functions.length && !codePresent && !scanTruncated)
    reader.fail("declared functions have no code section");
  if (!unavailable.has(2)) {
    for (const item of report.imports) {
      if (item.kind === "function")
        report.functions.push({
          id: "f" + item.index,
          index: item.index,
          name: item.name,
          module: item.module,
          typeIndex: item.typeIndex,
          signature: report.types[item.typeIndex] ?? null,
          offset: item.offset,
          imported: true,
          status: "imported",
          instructions: [],
        });
    }
    report.functions.sort((a, b) => a.index - b.index);
    const functionCount = imported.get("function") + functions.length;
    const names = new Map();
    for (const item of report.exports) {
      if (item.kind !== "function") continue;
      if (!unavailable.has(3) && item.index >= functionCount)
        reader.fail("invalid function export index", item.offset);
      if (!names.has(item.index)) names.set(item.index, []);
      names.get(item.index).push(item.name);
    }
    if (
      report.start !== null &&
      !unavailable.has(3) &&
      report.start >= functionCount
    )
      reader.fail("invalid start function index");
    codeRelocations.sort((a, b) => a.start - b.start);
    if (codeRelocations.some((r, i) => i && r.start < codeRelocations[i - 1].end))
      reader.fail("overlapping code relocations");
    let relocationIndex = 0;
    for (const fn of report.functions) {
      fn.exportNames = names.get(fn.index) ?? [];
      fn.name ??= fn.exportNames[0] ?? fn.id;
      if (fn.imported) continue;
      const uncertain = unknownCodeRelocations || scanTruncated;
      let affected = uncertain;
      for (const instruction of fn.instructions) {
        let relocated = false;
        while (codeRelocations[relocationIndex]?.start < instruction.endOffset) {
          const r = codeRelocations[relocationIndex++];
          if (r.start <= instruction.offset || r.end > instruction.endOffset)
            reader.fail("code relocation outside an instruction immediate", r.start);
          relocated = true;
        }
        if (relocated || (uncertain && instruction.operands.length)) {
          instruction.targetStatus = "unapplied-relocation-possible";
          affected = true;
        }
        if (
          instruction.mnemonic === "call" ||
          instruction.mnemonic === "ref.func"
        ) {
          if (!instruction.targetStatus && instruction.operands[0] >= functionCount)
            reader.fail("invalid function index", instruction.offset);
          else if (!instruction.targetStatus) instruction.target = "f" + instruction.operands[0];
        }
        if (instruction.mnemonic === "call_indirect" && !instruction.targetStatus)
          instruction.targetStatus = "runtime-table-index";
      }
      // A partial decoder may have stopped before reaching later fixups.
      while (codeRelocations[relocationIndex]?.start < fn.endOffset) {
        const r = codeRelocations[relocationIndex++];
        if (fn.status !== "partial" || r.end > fn.endOffset)
          reader.fail("code relocation outside decoded function", r.start);
        affected = true;
      }
      if (affected) {
        fn.status = "partial";
        fn.pseudocode = { status: "unavailable", lines: [] };
        fn.diagnostics.push({ offset: fn.offset, message: "Code relocation prevents reconstruction of final executable values" });
        if (uncertain) fn.cfg = { status: "unavailable", nodes: [], edges: [] };
      }
    }
  }
  for (const fn of report.functions) {
    if (fn.status !== "partial") continue;
    if (report.diagnostics.length >= 256) {
      report.info.diagnosticsTruncated = true;
      break;
    }
    report.diagnostics.push({ function: fn.id, ...fn.diagnostics[0] });
  }
  if (report.diagnostics.length) report.info.status = "partial";
  return report;
}
