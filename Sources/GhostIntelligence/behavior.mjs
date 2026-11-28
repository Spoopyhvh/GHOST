import { flowGraph, outputInfluences } from "./flow.mjs";

const arithmetic = new Set([
  "add",
  "sub",
  "mul",
  "and",
  "or",
  "xor",
  "shl",
  "shr",
  "ashr",
]);
const memoryOperations = new Map([
  ["load32", "stack-read"],
  ["load64", "stack-read"],
  ["frame.add32", "stack-read"],
  ["store32", "stack-write"],
  ["store64", "stack-write"],
  ["frame.save", "frame-save"],
  ["frame.restore", "frame-restore"],
  ["frame.establish", "frame-establishment"],
  ["stack.adjust", "stack-adjustment"],
]);

export function analysisContext(report, fn) {
  const semantic = fn.semantic;
  return {
    schema: 1,
    architecture: report.info.architecture,
    function: fn.address,
    name: fn.name,
    end: fn.end,
    functionEvidence: {
      confidence: fn.confidence ?? null,
      provenance: fn.provenance ?? null,
    },
    provenance:
      "GhostCore decoded instructions, normalized IR, SSA and observed CFG",
    status: semantic?.status ?? "legacy",
    assumptions: [
      "Results are confined to the saved function interval and available decoded instructions.",
      "Observed carriers and return projections are not source-language declarations.",
      "Observed direct edges and references do not establish indirect targets or path feasibility.",
    ],
    limitations: [
      ...(semantic?.limitations ?? []),
      "Purity, external side effects, call transitivity and general memory aliasing remain unresolved.",
    ],
  };
}

// GhostCore emits these tables in instruction-address order.
function intervalRows(rows, addressOf, fn) {
  function lowerBound(address) {
    const target = BigInt(address);
    let lower = 0;
    let upper = rows.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (BigInt(addressOf(rows[middle])) < target) lower = middle + 1;
      else upper = middle;
    }
    return lower;
  }
  return rows.slice(lowerBound(fn.address), lowerBound(fn.end));
}

function rowsForFunction(report, fn) {
  return {
    reachableIR: (fn.semantic?.ir ?? []).filter((row) => row.reachable),
    instructions: intervalRows(report.instructions, (row) => row.address, fn),
    xrefs: intervalRows(report.xrefs ?? [], (row) => row.from, fn),
  };
}

function observeTransfers(report, instructions, ir) {
  const calls = instructions.filter((row) => row.flow === "call");
  const targets = new Set(calls.map((row) => row.target).filter(Boolean));
  const resolved = new Map();
  // A resolved function start is one with a discovered function at the exact
  // target. No interprocedural behavior is attributed through this edge.
  for (const candidate of report.functions) {
    if (targets.has(candidate.address))
      resolved.set(candidate.address, candidate.name);
  }
  return calls.map((row) => ({
    kind: "call",
    address: row.address,
    operation: row.mnemonic,
    target: row.target ?? null,
    targetFunction: resolved.get(row.target) ?? null,
    reachable: ir.get(row.address)?.reachable ?? null,
    confidence: row.target ? "decoded-direct-transfer" : "unresolved-target",
  }));
}

// Follow memory phi operands for one storage cell. Repeated visits are normal
// at loop headers. Only an instruction that writes this cell can be a leaf.
function reachingStores(roots, slot, definitions, writes, budget) {
  const pending = roots.map((id) => ({ id, exit: false }));
  const active = new Set();
  const visited = new Set();
  const stores = new Set();
  let unresolved = pending.length === 0;
  while (pending.length) {
    if (--budget.remaining < 0) {
      unresolved = true;
      break;
    }
    const { id, exit } = pending.pop();
    if (exit) {
      active.delete(id);
      continue;
    }
    if (active.has(id)) {
      unresolved = true;
      continue;
    }
    if (visited.has(id)) continue;
    visited.add(id);
    const def = definitions.get(id);
    if (!def || def.register !== slot) {
      unresolved = true;
    } else if (def.op === "phi") {
      if (!def.operands?.length || def.operands.length !== def.predecessors?.length ||
          def.operands.length > budget.remaining - pending.length) {
        unresolved = true;
      } else {
        active.add(id);
        pending.push({ id, exit: true });
        for (const operand of def.operands) pending.push({ id: operand, exit: false });
      }
    } else if (writes.get(def.address)?.slots.has(slot) &&
               writes.get(def.address).effect === def.op) {
      stores.add(def.address);
    } else {
      unresolved = true;
    }
  }
  const addresses = [...stores].sort();
  return {
    slot,
    addresses,
    status: unresolved || !stores.size ? "unresolved"
      : stores.size === 1 ? "definite" : "possible",
  };
}

function observeStack(operations, semantic) {
  const definitions = new Map();
  const duplicates = new Set();
  for (const row of semantic?.ssa ?? []) {
    if (definitions.has(row.id)) duplicates.add(row.id);
    definitions.set(row.id, row);
  }
  for (const id of duplicates) definitions.delete(id);
  const byAddress = new Map();
  for (const row of definitions.values()) {
    if (!byAddress.has(row.address)) byAddress.set(row.address, []);
    byAddress.get(row.address).push(row);
  }
  const writes = new Map();
  for (const row of operations) {
    if (row.memoryAccess?.access === "write" || memoryOperations.get(row.op) === "stack-write")
      writes.set(row.address, {
        slots: new Set(row.writes),
        effect: row.op === "store.bytes" ? "extract.byte" : row.op,
      });
  }
  const budget = { remaining: duplicates.size ? 0 : 32768 };
  return operations
    .filter((row) => row.memoryAccess || memoryOperations.has(row.op))
    .map((row) => {
      const kind = row.memoryAccess
        ? "stack-" + row.memoryAccess.access
        : memoryOperations.get(row.op);
      const candidates = kind === "stack-write" ? row.writes : row.operands;
      const slots = candidates.filter((label) => label.startsWith("stack_"));
      const slot = slots.length === 1 ? slots[0] : null;
      const seen = new Set();
      const reachingDefinitions = [];
      if (slots.length && kind === "stack-read") {
        for (const definition of byAddress.get(row.address) ?? []) {
          if (definition.op === "phi" || definition.op === "input") continue;
          for (const operand of definition.operands) {
            const reaching = definitions.get(operand);
            if (reaching && slots.includes(reaching.register) && !seen.has(reaching.id)) {
              seen.add(reaching.id);
              reachingDefinitions.push({
                id: reaching.id,
                address: reaching.address,
                operation: reaching.op,
              });
            }
          }
        }
      }
      return {
        kind,
        address: row.address,
        operation: row.op,
        slot,
        width: slots.length ? row.valueBits : null,
        reachingDefinitions,
        ...(kind === "stack-read" && semantic.status === "modeled" ? {
          reachingStores: slots.map((label) => reachingStores(
            reachingDefinitions.filter((def) => definitions.get(def.id).register === label)
              .map((def) => def.id),
            label, definitions, writes, budget)),
        } : {}),
        confidence: slots.length > 1 ? "modeled-local-bytes"
          : slot ? "modeled-stack-slot" : "observed-frame-operation",
      };
    });
}

function observeAddresses(xrefs, ir) {
  return xrefs
    .filter((row) => ["data", "page"].includes(row.kind))
    .map((row) => ({
      kind: "address-reference",
      address: row.from,
      target: row.to,
      referenceKind: row.kind,
      reachable: ir.get(row.from)?.reachable ?? null,
      confidence: "decoded-address-reference",
    }));
}

function metrics(fn) {
  const cfg = fn.cfg;
  const reachable = new Set(cfg?.reachable ?? []);
  const successors = new Map();
  for (const edge of cfg?.edges ?? []) {
    if (!reachable.has(edge.from) || !reachable.has(edge.to)) continue;
    if (!successors.has(edge.from)) successors.set(edge.from, new Set());
    successors.get(edge.from).add(edge.to);
  }
  const counts = [...successors.values()].map((targets) => targets.size);
  return {
    blocks: reachable.size,
    edges: counts.reduce((n, degree) => n + degree, 0),
    loops: fn.semantic?.loops?.length ?? 0,
    directBranchComplexity: reachable.size
      ? 1 + counts.reduce((n, degree) => n + Math.max(0, degree - 1), 0)
      : null,
  };
}

export function memoryDependencies(report, fn) {
  const xrefs = intervalRows(report.xrefs ?? [], (row) => row.from, fn);
  const reachableIR = (fn.semantic?.ir ?? []).filter((row) => row.reachable);
  const operations = new Map(
    (fn.semantic?.ir ?? []).map((row) => [row.address, row]),
  );
  return {
    ...analysisContext(report, fn),
    items: [
      ...observeStack(reachableIR, fn.semantic),
      ...observeAddresses(xrefs, operations),
      ...reachableIR
        .filter((row) => row.op === "opaque")
        .map((row) => ({
          kind: "unresolved-effect",
          address: row.address,
          operation: row.decoded,
          confidence: "unmodeled",
        })),
    ],
  };
}

export function analyzeBehavior(report, fn, view = "overview") {
  const context = analysisContext(report, fn);
  const { reachableIR, instructions, xrefs } = rowsForFunction(report, fn);
  const graph = flowGraph(fn);
  const scalar = fn.semantic?.status === "modeled";
  const inputs = scalar
    ? fn.semantic.ssa
        .filter((row) => row.op === "input")
        .map((row) => ({
          kind: "input",
          address: row.address,
          definition: row.id,
          register: row.register,
          width: row.width,
          confidence: "modeled-entry-carrier",
        }))
    : [];
  const outputs = scalar
    ? reachableIR
        .filter((row) => row.op === "return")
        .map((row) => ({
          kind: "return",
          address: row.address,
          width: row.valueBits,
          carriers: row.operands,
          ...outputInfluences(graph, row.address),
          confidence: "modeled-return-projection",
        }))
    : [];
  const branches = reachableIR
    .filter((row) => row.op === "branch")
    .map((row) => ({
      kind: "branch",
      address: row.address,
      predicate: row.predicate,
      confidence: "modeled-operation",
    }));
  const arithmetics = reachableIR
    .filter((row) => arithmetic.has(row.op))
    .map((row) => ({
      kind: "arithmetic",
      address: row.address,
      operation: row.op,
      width: row.valueBits,
      confidence: "modeled-operation",
    }));
  const operations = new Map(
    (fn.semantic?.ir ?? []).map((row) => [row.address, row]),
  );
  const calls = observeTransfers(report, instructions, operations);
  const stack = observeStack(reachableIR, fn.semantic);
  const references = observeAddresses(xrefs, operations);
  const unresolved = reachableIR
    .filter((row) => row.op === "opaque")
    .map((row) => ({
      kind: "unresolved",
      address: row.address,
      operation: row.decoded,
      confidence: "unmodeled",
    }));
  const observations = [
    ...inputs,
    ...outputs,
    ...branches,
    ...arithmetics,
    ...calls,
    ...stack,
    ...references,
    ...unresolved,
  ];

  return {
    ...context,
    graphStatus: graph.status,
    graphLimits: graph.limits,
    confidence: scalar
      ? "modeled-scalar-projection"
      : "partial-decoder-evidence",
    metrics: {
      ...metrics(fn),
      instructions: instructions.length,
      reachableIROperations: reachableIR.length,
      opaqueOperations: unresolved.length,
    },
    counts: {
      inputs: inputs.length,
      returnSites: outputs.length,
      branchSites: branches.length,
      arithmeticSites: arithmetics.length,
      callSites: calls.length,
      localStackOperations: stack.length,
      addressReferences: references.length,
    },
    effects: {
      status:
        !scalar || calls.length || references.length
          ? "external-effects-unresolved"
          : "closed-scalar-projection",
      machinePurity: "undetermined",
    },
    items: observations.filter((row) => {
      if (view === "overview") return true;
      if (view === "inputs") return row.kind === "input";
      if (view === "outputs") return row.kind === "return";
      return (
        memoryKinds.has(row.kind) ||
        ["call", "address-reference", "unresolved"].includes(row.kind)
      );
    }),
  };
}

const memoryKinds = new Set(memoryOperations.values());
