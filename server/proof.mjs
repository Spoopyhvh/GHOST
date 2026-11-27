import { compareMemory } from "../Sources/GhostProof/memory.mjs";
import { memoryProofOutputSchema } from "../Sources/GhostProof/memory-schema.mjs";
import { compareNativeProjections } from "../Sources/GhostProof/native.mjs";
import {
  compareExpressions,
  exploreDecisionTree,
} from "../Sources/GhostProof/proof.mjs";

export function registerProofTools(
  tool,
  { z, project, address, findFunction, load },
) {
  const shared = {
    width: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]),
    inputs: z.array(z.string().max(16)).max(8),
    assume: z.array(z.json()).max(8).default([]),
  };
  tool(
    "proof_compare_expressions",
    "Compare pure fixed-width arithmetic expressions using Z3",
    {
      ...shared,
      left: z.json(),
      right: z.json(),
    },
    compareExpressions,
  );
  tool(
    "sym_explore_decision_tree",
    "Explore explicitly authored scalar branch specifications using Z3",
    {
      ...shared,
      program: z.json(),
      strategy: z.enum(["depth-first", "breadth-first"]).default("depth-first"),
      queryBudget: z.int().min(1).max(64).default(32),
    },
    exploreDecisionTree,
  );
  tool(
    "proof_compare_memory_effects",
    "Compare pure finite-array transformations and replay any counterexample",
    { spec: z.json() },
    ({ spec }) => compareMemory(spec),
  );
  const carrierList = z.array(z.string().max(24)).max(8);
  tool(
    "proof_compare_functions",
    "Compare straight-line scalar returns, including promoted stack slots, in two approved snapshots",
    {
      project,
      address,
      other: project,
      otherAddress: address,
      leftCarriers: carrierList,
      rightCarriers: carrierList,
      assume: shared.assume,
    },
    (a, r) => {
      const otherReport = load(a.other);
      // Older saved projects remain readable. Only lifts from the audited
      // producer can serve as premises for a new machine-code proof.
      if ([r, otherReport].some((report) => report.info?.engineRevision !== "8.1.0"))
        return {
          status: "unsupported",
          scope: "Native scalar return projection",
          diagnostics: ["Reanalyze and save both inputs with the current native engine before comparing their return values."],
          counterexample: null,
        };
      return compareNativeProjections(
        findFunction(r, a.address),
        findFunction(otherReport, a.otherAddress),
        a.leftCarriers,
        a.rightCarriers,
        a.assume,
      );
    },
  );
}

export function proofOutputSchemas(z) {
  const common = {
    solver: z.literal("Z3"),
    scope: z.string(),
    width: z.int(),
    assumptions: z.array(z.json()),
  };
  const values = z.record(z.string(), z.string());
  return {
    proof_compare_memory_effects: memoryProofOutputSchema(z),
    proof_compare_functions: z.looseObject({
      scope: z.string(),
      status: z.enum([
        "proven-equivalent",
        "proven-different",
        "inconclusive",
        "unsupported",
      ]),
      counterexample: z
        .strictObject({ inputs: values, left: z.string(), right: z.string() })
        .nullable(),
      diagnostics: z.array(z.string()),
    }),
    proof_compare_expressions: z.strictObject({
      ...common,
      status: z.enum(["proven-equivalent", "proven-different", "inconclusive"]),
      counterexample: z
        .strictObject({ inputs: values, left: z.string(), right: z.string() })
        .nullable(),
      diagnostics: z.array(z.string()),
    }),
    sym_explore_decision_tree: z.strictObject({
      ...common,
      status: z.enum(["complete-for-decision-tree", "inconclusive"]),
      strategy: z.enum(["breadth-first", "depth-first"]),
      queries: z.int(),
      unexploredRoots: z.int(),
      unknown: z.int(),
      pruned: z.int(),
      paths: z.array(
        z.strictObject({
          conditions: z.array(
            z.strictObject({ predicate: z.json(), taken: z.boolean() }),
          ),
          resultExpression: z.json(),
          example: values,
          result: z.string(),
        }),
      ),
    }),
  };
}
