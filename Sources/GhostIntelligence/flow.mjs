const maxValues = 4096;
const maxEdges = 32768;
const maxVisited = 8192;

const valueId = (name) => "value:" + name;
const instructionId = (address) => "instruction:" + address;

export function flowGraph(fn) {
  const semantic = fn.semantic;
  const nodes = new Map();
  const edges = [];
  const outgoing = new Map();
  const incoming = new Map();
  const edgeKeys = new Set();
  const limits = [];
  const assumptions = [
    "Data edges describe observed definition-use relationships in GhostCore's scalar model.",
    "Control edges describe possible influence on the observed CFG. They do not establish path feasibility.",
    "The graph does not model effects across calls or aliases beyond promoted stack slots.",
  ];
  if (semantic?.status !== "modeled") {
    return {
      status: "unavailable",
      nodes,
      edges,
      outgoing,
      incoming,
      control: "unavailable",
      limits: [
        "This function does not have a complete modeled scalar projection.",
      ],
      assumptions,
    };
  }
  if (semantic.ssa.length > maxValues) {
    return {
      status: "budget-exhausted",
      nodes,
      edges,
      outgoing,
      incoming,
      control: "unavailable",
      limits: ["SSA entry count exceeds the graph budget."],
      assumptions,
    };
  }

  const operations = semantic.ir.filter((op) => op.reachable);
  const operationByAddress = new Map(operations.map((op) => [op.address, op]));
  for (const op of operations) {
    const id = instructionId(op.address);
    nodes.set(id, {
      id,
      nodeType: "instruction",
      address: op.address,
      operation: op.op,
    });
  }
  for (const row of semantic.ssa) {
    const id = valueId(row.id);
    nodes.set(id, {
      id,
      nodeType: "value",
      address: row.address,
      operation: row.op,
      register: row.register,
      bits: row.width,
      constant: row.constant ?? null,
    });
  }

  function edge(from, to, kind, address, predecessor = null) {
    if (edges.length >= maxEdges) return;
    if (!nodes.has(from) || !nodes.has(to)) return;
    const key = `${from}|${to}|${kind}|${predecessor ?? ""}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    const row = {
      from,
      to,
      kind,
      address,
      predecessor,
      confidence: kind === "data" ? "observed-ssa" : "possible-control",
    };
    edges.push(row);
    if (!outgoing.has(from)) outgoing.set(from, []);
    if (!incoming.has(to)) incoming.set(to, []);
    outgoing.get(from).push(row);
    incoming.get(to).push(row);
  }

  // Phi rows pair each operand with its predecessor. The flattened reference
  // inventory cannot distinguish duplicate sources on different CFG routes.
  for (const definition of semantic.ssa) {
    definition.operands.forEach((operand, index) => {
      edge(
        valueId(operand),
        valueId(definition.id),
        "data",
        definition.address,
        definition.op === "phi"
          ? (definition.predecessors?.[index] ?? null)
          : null,
      );
    });
  }
  for (const reference of semantic.references) {
    if (["branch", "return"].includes(reference.user)) {
      edge(
        valueId(reference.definition),
        instructionId(reference.address),
        "data",
        reference.address,
      );
    }
  }

  const control = controlGuards(fn, operations);
  if (control) {
    const { guards, branches, successors } = control;
    for (const op of operations) {
      for (const guard of guards.get(op.block) ?? []) {
        edge(instructionId(guard), instructionId(op.address), "control", guard);
      }
    }
    for (const definition of semantic.ssa) {
      if (definition.op === "input") continue;
      const block = operationByAddress.get(definition.address)?.block;
      for (const guard of guards.get(block) ?? []) {
        edge(instructionId(guard), valueId(definition.id), "control", guard);
      }
      if (definition.op === "phi" && new Set(definition.operands).size > 1) {
        for (const predecessor of definition.predecessors ?? []) {
          for (const guard of guards.get(predecessor) ?? []) {
            edge(
              instructionId(guard),
              valueId(definition.id),
              "control",
              guard,
              predecessor,
            );
          }
          // A short arm of a triangle may reach the phi directly from the
          // guarding branch, with no separate predecessor on that arm.
          const branch = branches.get(predecessor);
          const continues = branch && successors.get(predecessor)?.has(block);
          if (continues) {
            edge(
              instructionId(branch.address),
              valueId(definition.id),
              "control",
              branch.address,
              predecessor,
            );
          }
        }
      }
    }
  } else {
    limits.push(
      "Control dependencies require a complete observed CFG with a postdominator tree.",
    );
  }
  if (edges.length >= maxEdges)
    limits.push("Dependency edge budget reached. Returned edges are a prefix.");

  return {
    nodes,
    edges,
    outgoing,
    incoming,
    assumptions,
    limits,
    status: edges.length >= maxEdges ? "budget-exhausted" : "available",
    control: control ? "observed-cfg" : "unavailable",
  };
}

function controlGuards(fn, operations) {
  const cfg = fn.cfg;
  const reachable = new Set(cfg?.reachable ?? []);
  const postdominator = new Map(
    (fn.semantic.dominators ?? [])
      .filter((row) => row.reachable)
      .map((row) => [row.address, row.ipostdom]),
  );
  if (
    !reachable.size ||
    [...reachable].some((address) => !postdominator.get(address))
  )
    return null;

  const successors = new Map();
  for (const { from, to } of cfg.edges) {
    if (!reachable.has(from) || !reachable.has(to)) continue;
    if (!successors.has(from)) successors.set(from, new Set());
    successors.get(from).add(to);
  }
  const guards = new Map();
  const branches = new Map(
    operations
      .filter((row) => row.op === "branch")
      .map((row) => [row.block, row]),
  );
  for (const op of branches.values()) {
    const targets = successors.get(op.block);
    if (!targets || targets.size < 2) continue;
    const join = postdominator.get(op.block);
    for (let cursor of targets) {
      const visited = new Set();
      while (cursor !== join) {
        if (!reachable.has(cursor) || visited.has(cursor)) return null;
        visited.add(cursor);
        if (!guards.has(cursor)) guards.set(cursor, new Set());
        guards.get(cursor).add(op.address);
        cursor = postdominator.get(cursor);
      }
    }
  }
  return { guards, branches, successors };
}

function anchorNodes(graph, anchor) {
  if (anchor.kind === "definition") {
    const id = valueId(anchor.id);
    if (graph.nodes.has(id)) return [id];
  } else {
    const address = "0x" + BigInt(anchor.address).toString(16);
    const id = instructionId(address);
    if (graph.nodes.has(id)) {
      return [
        id,
        ...[...graph.nodes.values()]
          .filter(
            (node) =>
              node.nodeType === "value" &&
              node.address === address &&
              node.operation !== "input" &&
              node.operation !== "phi",
          )
          .map((node) => node.id),
      ];
    }
  }
  throw Error("Anchor is outside the modeled function or its SSA definitions");
}

function walk(graph, roots, direction, mode) {
  const adjacency = direction === "forward" ? graph.outgoing : graph.incoming;
  const visited = new Map();
  // Remember separate paths with and without control influence, even when the
  // paths meet at the same definition. The graph may contain loop-carried cycles.
  const queue = roots.map((id) => ({ id, depth: 0, controlled: false }));
  const enqueued = new Set(roots.map((id) => id + "|false"));
  for (let i = 0; i < queue.length && i < maxVisited; i++) {
    const current = queue[i];
    const existing = visited.get(current.id);
    if (!existing) visited.set(current.id, current);
    else if (existing.controlled && !current.controlled)
      visited.set(current.id, current);
    for (const row of adjacency.get(current.id) ?? []) {
      if (mode === "data" && row.kind !== "data") continue;
      const id = direction === "forward" ? row.to : row.from;
      const controlled = current.controlled || row.kind === "control";
      const key = id + "|" + controlled;
      if (!enqueued.has(key)) {
        enqueued.add(key);
        queue.push({ id, depth: current.depth + 1, controlled });
      }
    }
  }
  return { visited, truncated: queue.length > maxVisited };
}

export function traceFlow(graph, anchor, direction, mode = "data") {
  if (!graph.nodes.size) return { items: [], truncated: false };
  const roots = anchorNodes(graph, anchor);
  const result = walk(graph, roots, direction, mode);
  return {
    items: [...result.visited.values()].map((item) => {
      const node = graph.nodes.get(item.id);
      return {
        ...node,
        depth: item.depth,
        influence: item.depth
          ? item.controlled
            ? "possible-control"
            : "observed-ssa"
          : "anchor",
      };
    }),
    truncated: result.truncated,
  };
}

export function outputInfluences(graph, address) {
  if (!graph.nodes.size)
    return {
      inputs: [],
      inputSliceTruncated: graph.status === "budget-exhausted",
    };
  const result = walk(graph, [instructionId(address)], "backward", "all");
  const inputs = [...result.visited.values()]
    .filter((item) => graph.nodes.get(item.id)?.operation === "input")
    .map((item) => ({
      definition: item.id.slice("value:".length),
      register: graph.nodes.get(item.id).register,
      influence: item.controlled ? "possible-control" : "observed-ssa",
    }));
  return { inputs, inputSliceTruncated: result.truncated };
}
