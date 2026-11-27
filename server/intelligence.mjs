import { z } from "zod";
import { flowGraph, traceFlow } from "../Sources/GhostIntelligence/flow.mjs";
import {
  analysisContext,
  analyzeBehavior,
  memoryDependencies,
} from "../Sources/GhostIntelligence/behavior.mjs";

const addr = z.string().regex(/^0x[0-9a-fA-F]{1,16}$/);
const anchor = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("definition"),
    id: z.string().min(1).max(100),
  }),
  z.strictObject({ kind: z.literal("instruction"), address: addr }),
]);
const commonPage = {
  offset: z.int().min(0).max(1000000).default(0),
  limit: z.int().min(1).max(128).default(32),
};

function paginate(items, { offset = 0, limit = 32 }) {
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    next: offset + limit < items.length ? offset + limit : null,
  };
}

function context(report, fn, graph) {
  const evidence = analysisContext(report, fn);
  return {
    ...evidence,
    graphStatus: graph.status,
    controlCoverage: graph.control,
    assumptions: [...evidence.assumptions, ...graph.assumptions],
    limitations: [...evidence.limitations, ...graph.limits],
  };
}

export function registerIntelligenceTools(
  tool,
  { project, address, findFunction },
) {
  const at = { project, address, ...commonPage };
  const graphMode = z.enum(["data", "all"]).default("data");
  tool(
    "analyze_function_behavior",
    "Return an evidence-backed function package with modeled inputs, return influences, operations, effects and observed CFG metrics.",
    {
      ...at,
      view: z
        .enum(["overview", "inputs", "outputs", "effects"])
        .default("overview"),
    },
    (request, snapshot) => {
      const fn = findFunction(snapshot, request.address);
      const { items, ...summary } = analyzeBehavior(snapshot, fn, request.view);
      return { ...summary, view: request.view, ...paginate(items, request) };
    },
  );
  for (const direction of ["forward", "backward"]) {
    tool(
      "trace_dataflow_" + direction,
      `Page the modeled ${direction} slice of an instruction or an SSA definition. Optional control edges describe possible influence.`,
      { ...at, anchor, mode: graphMode },
      (request, snapshot) => {
        const fn = findFunction(snapshot, request.address);
        const graph = flowGraph(fn);
        const { items, truncated } = traceFlow(
          graph,
          request.anchor,
          direction,
          request.mode,
        );
        return {
          ...context(snapshot, fn, graph),
          mode: request.mode,
          direction,
          anchor: request.anchor,
          truncated,
          ...paginate(items, request),
        };
      },
    );
  }
  tool(
    "get_dependency_graph",
    "Page typed model edges between SSA values and instruction sites, with phi predecessor evidence.",
    { ...at, mode: graphMode },
    (request, snapshot) => {
      const fn = findFunction(snapshot, request.address);
      const graph = flowGraph(fn);
      const edges =
        request.mode === "all"
          ? graph.edges
          : graph.edges.filter((row) => row.kind === "data");
      const page = paginate(edges, request);
      const ids = new Set(page.items.flatMap((row) => [row.from, row.to]));
      return {
        ...context(snapshot, fn, graph),
        mode: request.mode,
        ...page,
        nodes: [...ids].map((id) => graph.nodes.get(id)),
      };
    },
  );
  tool(
    "get_memory_dependencies",
    "Page promoted stack-slot accesses and reaching definitions, observed address references and unmodeled effects.",
    at,
    (request, snapshot) => {
      const fn = findFunction(snapshot, request.address);
      const { items, ...summary } = memoryDependencies(snapshot, fn);
      return { ...summary, ...paginate(items, request) };
    },
  );
}

const row = z.looseObject;
const node = row({
  id: z.string(),
  nodeType: z.enum(["value", "instruction"]),
  address: addr,
  operation: z.string(),
});
const edge = row({
  from: z.string(),
  to: z.string(),
  kind: z.enum(["data", "control"]),
  address: addr,
  confidence: z.enum(["observed-ssa", "possible-control"]),
  predecessor: z.string().nullable(),
});
const observation = row({
  kind: z.string(),
  address: addr,
  confidence: z.string(),
});
const paged = (item) => ({
  items: z.array(item),
  total: z.int().nonnegative(),
  next: z.int().nullable(),
});
const identity = {
  schema: z.literal(1),
  function: addr,
  architecture: z.string(),
  provenance: z.string(),
  status: z.string(),
  assumptions: z.array(z.string()),
  limitations: z.array(z.string()),
};

export function intelligenceSchema(name) {
  if (name === "analyze_function_behavior") {
    return row({
      ...identity,
      ...paged(observation),
      view: z.string(),
      confidence: z.string(),
      counts: row({
        inputs: z.int(),
        returnSites: z.int(),
        callSites: z.int(),
      }),
      metrics: row({
        blocks: z.int(),
        edges: z.int(),
        directBranchComplexity: z.int().nullable(),
      }),
      effects: row({
        status: z.string(),
        machinePurity: z.literal("undetermined"),
      }),
    });
  }
  if (name === "get_memory_dependencies")
    return row({ ...identity, ...paged(observation) });
  if (name === "get_dependency_graph")
    return row({
      ...identity,
      ...paged(edge),
      nodes: z.array(node),
      graphStatus: z.string(),
    });
  if (name === "trace_dataflow_forward" || name === "trace_dataflow_backward") {
    return row({
      ...identity,
      ...paged(node.extend({ depth: z.int(), influence: z.string() })),
      direction: z.enum(["forward", "backward"]),
      anchor,
      truncated: z.boolean(),
    });
  }
  return undefined;
}
