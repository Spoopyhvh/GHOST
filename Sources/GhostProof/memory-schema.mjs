export function memoryProofOutputSchema(z) {
  const name = z.string().regex(/^[a-z][a-z0-9_]{0,15}$/);
  const word = z.string().regex(/^0x[0-9a-f]{1,16}$/);
  const integer = z.int().nonnegative();
  const words = z.record(name, word);
  const arrays = z.record(name, z.array(word));
  const witness = { inputs: words, arrays };
  const outputs = z.strictObject({ value: word.nullable(), memory: arrays });
  return z.strictObject({
    solver: z.literal("Z3"),
    scope: z.string(),
    model: z.literal("ghost-finite-arrays/v1"),
    width: z.union([z.literal(8), z.literal(16), z.literal(32), z.literal(64)]),
    arrays: z.record(name, z.int().min(1).max(32)),
    assumptions: z.array(z.json()),
    limits: z.record(z.string(), integer),
    checksPerformed: integer.max(19),
    status: z.enum(["proven-equivalent", "proven-different", "inconclusive"]),
    diagnostics: z.array(
      z.strictObject({ code: z.string(), message: z.string() }),
    ),
    aliases: z.array(
      z.strictObject({
        query: integer,
        leftObject: name,
        rightObject: name,
        status: z.enum(["disjoint", "must-alias", "may-alias", "unknown"]),
      }),
    ),
    invalidAccess: z
      .strictObject({
        ...witness,
        location: z.string(),
        index: word,
        length: integer,
      })
      .nullable(),
    counterexample: z
      .strictObject({
        ...witness,
        left: outputs,
        right: outputs,
        differences: z.array(
          z.discriminatedUnion("kind", [
            z.strictObject({
              kind: z.literal("value"),
              left: word,
              right: word,
            }),
            z.strictObject({
              kind: z.literal("memory"),
              port: name,
              index: integer,
              left: word,
              right: word,
            }),
          ]),
        ),
        replayVerified: z.literal(true),
      })
      .nullable(),
  });
}
