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
    }),
  ),
  get_ssa: page(
    object({
      id: z.string(),
      address: addr,
      op: z.string(),
      register: z.string(),
      width: z.int(),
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
export function outputSchema(name) {
  return result[name]
    ? {
        outputSchema: object({
          provenance: z.literal("GHOST"),
          project: z.string(),
          data: result[name],
        }),
      }
    : {};
}
