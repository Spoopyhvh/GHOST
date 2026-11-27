import { functionContextSchema } from "./function-context.mjs";
import { knowledgeOutputSchemas } from "./knowledge.mjs";
import { vmOutputSchemas } from "./vm.mjs";
import { languageOutputSchemas } from "./languages.mjs";
import { atlasOutputSchemas } from "./atlas.mjs";
import { proofOutputSchemas } from "./proof.mjs";
import { intelligenceSchema } from "./intelligence.mjs";
import { evidenceOutputSchemas } from "./evidence-mcp.mjs";
import { z } from "zod";
const addr = z.string().regex(/^0x[0-9a-f]+$/);
const strings = z.array(z.string());
const object = (shape) => z.looseObject(shape);
const page = (item) =>
  object({
    items: z.array(item),
    total: z.int().nonnegative(),
    next: z.int().nullable(),
  });
const result = {
  get_function_context: functionContextSchema(z),
  get_native_metadata: page(
    object({
      name: z.string(),
      offset: addr,
      address: addr.optional(),
      size: addr.optional(),
      status: z.string().optional(),
    }),
  ),
  get_indirect_branches: page(
    object({ address: addr, flow: z.string(), resolution: z.string() }),
  ),
  get_ir: page(
    object({
      address: addr,
      block: addr,
      op: z.string(),
      operands: strings,
      writes: strings,
      valueBits: z
        .union([z.literal(32), z.literal(64)])
        .nullable()
        .optional(),
    }),
  ),
  get_ssa: page(
    object({
      id: z.string(),
      address: addr,
      op: z.string(),
      register: z.string(),
      width: z.int(),
      operationBits: z.union([z.literal(32), z.literal(64)]).optional(),
      constant: z
        .union([z.int().min(0).max(4294967295), addr])
        .nullable()
        .optional(),
      operands: strings,
    }),
  ),
  get_dominators: page(
    object({
      address: addr,
      idom: addr.nullable(),
      ipostdom: z.string().nullable(),
      reachable: z.boolean(),
    }),
  ),
  get_loop_analysis: page(
    z.union([
      object({ header: addr, latches: strings, members: strings }),
      object({ members: strings, cyclic: z.boolean(), reachable: z.boolean() }),
    ]),
  ),
  get_decompilation_diagnostics: page(
    object({ address: addr, reason: z.string() }),
  ),
  get_dataflow: page(
    z.union([
      object({ address: addr, in: strings, out: strings }),
      object({ address: addr, definition: z.string(), user: z.string() }),
    ]),
  ),
  get_variable_references: page(
    object({ definition: z.string(), address: addr, user: z.string() }),
  ),
  get_function_signature: object({
    inputs: strings,
    abi: z.string(),
    returnProjection: z.enum(["low 32 bits", "64 bits"]).nullable().optional(),
    userDeclaration: z.string().nullable(),
  }),
  get_inferred_types: page(
    object({ name: z.string(), bits: z.int(), storage: z.string() }),
  ),
  list_structures: page(object({ name: z.string().nullable() })),
  get_debug_info: page(object({})),
  get_source_mapping: page(
    object({
      start: addr,
      end: addr,
      file: z.string(),
      line: z.int(),
      col: z.int(),
    }),
  ),
  get_function_fingerprint: object({
    algorithm: z.literal("sha256"),
    digest: z.string(),
    start: addr,
    end: addr,
  }),
  match_functions: page(object({ address: addr, name: z.string() })),
  get_function_diff: page(
    object({
      ordinal: z.int(),
      before: object({ address: addr }).nullable(),
      after: object({ address: addr }).nullable(),
    }),
  ),
  get_analysis_confidence: object({
    status: z.string(),
    startEvidence: z.string(),
    opaqueOperations: z.int(),
  }),
  get_analysis_provenance: object({
    schema: z.int(),
    decoder: z.string(),
    intervalHash: z.string(),
  }),
  search_functions: page(object({ address: addr, name: z.string() })),
  assign_type: object({ address: addr, value: z.string(), kind: z.string() }),
  set_function_signature: object({
    address: addr,
    value: z.string(),
    kind: z.string(),
  }),
};
const luaMeta = {
  version: z.string().nullable(),
  kind: z.string(),
  provenance: z.string(),
};
const luaPage = page(object({})).extend(luaMeta);
const luaOutputs = {
  correlate_source: page(object({})).extend({
    status: z.string(),
    provenance: z.string(),
  }),
  get_info: object({
    ...luaMeta,
    info: object({}),
    diagnostics: page(object({})),
  }),
  get_function: object({ ...luaMeta, function: object({ id: z.string() }) }),
};
for (const name of [
  "get_ast",
  "disassemble",
  "list_functions",
  "decompile",
  "get_constants",
  "get_upvalues",
  "get_cfg",
  "get_call_graph",
  "get_xrefs",
  "get_simplified_source",
  "get_transformation_log",
])
  luaOutputs[name] = luaPage;
result.get_native_metadata = page(object({})).extend({
  format: z.string(),
  view: z.string(),
  status: z.string(),
  provenance: z.string(),
  limitations: strings,
});
result.get_privacy_status = object({
  telemetry: z.literal(false),
  networkByAnalysisWorkers: z.literal(false),
  offline: z.boolean(),
  exports: z.string(),
});
result.verify_project_integrity = object({
  sha256: z.string().length(64),
  bytes: z.int(),
  recorded: z.string().nullable(),
  status: z.enum(["verified", "mismatch", "legacy"]),
});
result.get_extension_info = object({
  apiVersion: z.literal(1),
  kinds: strings,
  groups: strings,
  fields: strings,
  provenance: z.string(),
});

Object.assign(
  result,
  proofOutputSchemas(z),
  evidenceOutputSchemas(z),
  atlasOutputSchemas(z),
  knowledgeOutputSchemas(z),
  vmOutputSchemas(z),
  languageOutputSchemas(z),
);

result.get_engine_capabilities = z.looseObject({
  release: z.string(),
  architectures: z.array(
    z.strictObject({ name: z.string(), coverage: z.string() }),
  ),
  nativeFormats: z.array(z.string()),
  provenance: z.string(),
});

export function outputSchema(name) {
  const schema = name.startsWith("lua_")
    ? luaOutputs[name.slice(4)]
    : (intelligenceSchema(name) ?? result[name]);
  return schema
    ? {
        outputSchema: object({
          provenance: z.literal("GHOST"),
          project: [
            "get_privacy_status",
            "get_extension_info",
            "atlas_search",
            "atlas_search_literals",
            "get_engine_capabilities",
            "proof_compare_memory_effects",
            "proof_compare_expressions",
            "sym_explore_decision_tree",
          ].includes(name)
            ? z.string().optional()
            : z.string(),
          data: schema,
        }),
      }
    : {};
}
