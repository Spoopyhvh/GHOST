const groups = Object.freeze({
  functions: [
    "id",
    "address",
    "end",
    "name",
    "demangledName",
    "kind",
    "parent",
    "line",
    "provenance",
    "confidence",
    "sha256",
  ],
  instructions: [
    "address",
    "offset",
    "size",
    "mnemonic",
    "operands",
    "flow",
    "target",
  ],
  symbols: ["address", "name", "kind"],
  xrefs: ["from", "to", "kind"],
  ssa: [
    "id",
    "address",
    "op",
    "register",
    "width",
    "operationBits",
    "constant",
    "live",
  ],
  cfg: ["from", "to", "kind"],
});
const bounds = Object.freeze({
  sourceScan: 65536,
  sourceRows: 8192,
  steps: 12,
  outputRows: 256,
  textUnits: 256,
  resultBytes: 131072,
});
const virtualFields = new Set([
  "address",
  "end",
  "offset",
  "target",
  "from",
  "to",
]);
const addressPattern = /^0x[0-9a-f]{1,16}$/i;

function shape(record, allowed, message) {
  if (
    record === null ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).some((field) => !allowed.includes(field))
  )
    throw Error(message);
}

function address(value) {
  return typeof value === "string" && addressPattern.test(value)
    ? BigInt(value)
    : null;
}

function uint(value, max, message) {
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw Error(message);
  return value;
}

function atom(value, field) {
  if (typeof value === "string") {
    if (virtualFields.has(field)) {
      const numeric = address(value);
      return numeric === null ? null : "0x" + numeric.toString(16);
    }
    return value.toWellFormed().slice(0, bounds.textUnits).toWellFormed();
  }
  if (typeof value === "boolean" || Number.isSafeInteger(value)) return value;
  return null;
}

function functionAt(report, start) {
  const functions = report.functions;
  if (!Array.isArray(functions)) return null;
  for (
    let index = 0;
    index < Math.min(functions.length, bounds.sourceScan);
    index++
  ) {
    if (address(functions[index]?.address) === start) return functions[index];
  }
  return null;
}

function select(report, source) {
  shape(
    source,
    ["group", "function", "limit"],
    "Expected a supported source descriptor",
  );
  const { group } = source;
  if (typeof group !== "string" || !Object.hasOwn(groups, group))
    throw Error("Unknown program source group");
  const columns = groups[group].slice();
  const limit = uint(
    source.limit ?? bounds.sourceRows,
    bounds.sourceRows,
    "Source row limit must be between 1 and 8192",
  );
  const requested = address(source.function);
  const usesFunction =
    group === "instructions" ||
    group === "xrefs" ||
    group === "ssa" ||
    group === "cfg";
  if (
    Object.hasOwn(source, "function") &&
    (!usesFunction || requested === null)
  )
    throw Error(
      "Function scope requires a supported group and a hexadecimal function start",
    );
  if ((group === "ssa" || group === "cfg") && requested === null)
    throw Error("This source group requires a function start");

  const fn = requested === null ? null : functionAt(report, requested);
  if (requested !== null && !fn)
    throw Error("Function start is absent from the selected snapshot");
  const end = fn && address(fn.end);
  if (fn && (end === null || end <= requested))
    throw Error("Snapshot function interval is invalid");

  let items;
  if (group === "functions")
    items =
      report.lua?.functions ?? report.language?.functions ?? report.functions;
  else if (group === "ssa") items = fn.semantic?.ssa;
  else if (group === "cfg") items = fn.cfg?.edges;
  else items = report[group];
  if (!Array.isArray(items))
    throw Error("The selected snapshot does not contain this analysis");

  const requiresRange = fn && (group === "instructions" || group === "xrefs");
  const rows = [];
  const clippedFields = new Set();
  const scanned = Math.min(items.length, bounds.sourceScan);
  let available = 0;
  for (let i = 0; i < scanned; i++) {
    const item = items[i];
    if (requiresRange) {
      const point = address(group === "xrefs" ? item.from : item.address);
      if (point === null || point < requested || point >= end) continue;
    }
    available++;
    if (rows.length >= limit) continue;
    rows.push(
      Object.fromEntries(
        columns.map((field) => {
          const raw = item[field];
          if (typeof raw === "string" && raw.length > bounds.textUnits)
            clippedFields.add(field);
          return [field, atom(raw, field)];
        }),
      ),
    );
  }
  return {
    rows,
    columns,
    source: {
      group,
      function: fn ? atom(fn.address, "address") : null,
      functionEnd: fn ? atom(fn.end, "end") : null,
      scanned,
      observedRows: available,
      clipped: scanned < items.length || available > limit,
      clippedFields: columns.filter((field) => clippedFields.has(field)),
    },
  };
}

function checkField(field, columns) {
  if (typeof field !== "string" || !columns.includes(field))
    throw Error("Filter or transform uses an unavailable field");
}

function filterStep(rows, columns, step) {
  shape(step, ["op", "field", "test", "value"], "Invalid filter step");
  checkField(step.field, columns);
  if (!["equals", "prefix", "includes"].includes(step.test))
    throw Error("Unknown filter test");
  const value = atom(step.value, step.test === "equals" ? step.field : null);
  if (
    !Object.hasOwn(step, "value") ||
    (step.value !== null && value === null) ||
    (typeof step.value === "string" && step.value.length > bounds.textUnits)
  )
    throw Error("Filter value must be a bounded scalar");
  if (step.test === "equals")
    return rows.filter((row) => row[step.field] === value);
  if (typeof value !== "string" || !value)
    throw Error("Prefix and includes filters need nonempty text");
  return rows.filter((row) => {
    const text = row[step.field];
    return (
      typeof text === "string" &&
      (step.test === "prefix" ? text.startsWith(value) : text.includes(value))
    );
  });
}

function compare(left, right, field) {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  if (typeof left !== typeof right) return typeof left < typeof right ? -1 : 1;
  if (virtualFields.has(field)) {
    const a = address(left),
      b = address(right);
    if (a !== null && b !== null) return a === b ? 0 : a < b ? -1 : 1;
  }
  return left < right ? -1 : 1;
}

function apply(rows, columns, step) {
  if (step?.op === "filter")
    return { rows: filterStep(rows, columns, step), columns };
  if (step?.op === "project") {
    shape(step, ["op", "fields"], "Invalid projection step");
    const fields = step.fields;
    if (
      !Array.isArray(fields) ||
      fields.length < 1 ||
      fields.length > 12 ||
      new Set(fields).size !== fields.length
    )
      throw Error("Projection needs one to twelve distinct fields");
    for (const field of fields) checkField(field, columns);
    return {
      columns: [...fields],
      rows: rows.map((row) =>
        Object.fromEntries(fields.map((field) => [field, row[field]])),
      ),
    };
  }
  if (step?.op === "sort") {
    shape(step, ["op", "field", "direction"], "Invalid sort step");
    checkField(step.field, columns);
    if (!["ascending", "descending"].includes(step.direction))
      throw Error("Unknown sort direction");
    const sign = step.direction === "ascending" ? 1 : -1;
    rows.sort(
      (a, b) => sign * compare(a[step.field], b[step.field], step.field),
    );
    return { rows, columns };
  }
  if (step?.op === "take") {
    shape(step, ["op", "count"], "Invalid take step");
    const count = uint(
      step.count,
      bounds.outputRows,
      "Take count must be between 1 and 256",
    );
    return { rows: rows.slice(0, count), columns };
  }
  if (step?.op === "count-by") {
    shape(step, ["op", "field"], "Invalid count-by step");
    checkField(step.field, columns);
    const counts = new Map();
    for (const row of rows)
      counts.set(row[step.field], (counts.get(row[step.field]) ?? 0) + 1);
    return {
      columns: ["value", "count"],
      rows: Array.from(counts, ([value, count]) => ({ value, count })),
    };
  }
  throw Error("Unknown analysis program operation");
}

export function runAnalysisProgram(report, descriptor) {
  shape(
    descriptor,
    ["apiVersion", "kind", "id", "source", "steps"],
    "Invalid analysis program descriptor",
  );
  if (
    descriptor.apiVersion !== 2 ||
    descriptor.kind !== "analysis" ||
    typeof descriptor.id !== "string" ||
    !/^[a-z][a-z0-9.-]{0,63}$/.test(descriptor.id)
  )
    throw Error(
      "Expected an analysis program with API version 2 and a valid id",
    );
  if (
    !Array.isArray(descriptor.steps) ||
    !descriptor.steps.length ||
    descriptor.steps.length > bounds.steps
  )
    throw Error("Analysis programs need one to twelve steps");

  let { rows, columns, source } = select(report, descriptor.source);
  const stages = [];
  for (const step of descriptor.steps) {
    const inputRows = rows.length;
    ({ rows, columns } = apply(rows, columns, step));
    stages.push({
      operation: step.op,
      inputRows,
      outputRows: rows.length,
      ...(step.op === "count-by" ? { groupedBy: step.field } : {}),
    });
  }
  const result = {
    apiVersion: 2,
    kind: "analysis",
    id: descriptor.id,
    provenance: "Selected Ghost snapshot",
    source,
    stages,
    columns,
    total: rows.length,
    rows: rows.slice(0, bounds.outputRows),
    clipped: rows.length > bounds.outputRows,
  };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > bounds.resultBytes)
    throw Error(
      "Analysis result exceeds 128 KiB. Add a projection or take step.",
    );
  return result;
}
