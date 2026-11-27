const groups = [
  "ast",
  "bindings",
  "references",
  "constants",
  "transformations",
  "sections",
  "types",
  "imports",
  "exports",
  "diagnostics",
  "instructions",
  "control-flow",
  "pseudocode",
];

export function registerLanguageTools(tool, { project, page, z, windowOf }) {
  function language(report) {
    if (!report.language)
      throw Error(
        "Choose an approved JavaScript, Python, JVM or WebAssembly project",
      );
    return report.language;
  }
  const evidence = (r) => ({
    provenance: r.info.decoder,
    format: r.info.format,
  });
  tool(
    "language_get_info",
    "Inspect JavaScript, Python, JVM or WebAssembly reader metadata and diagnostics",
    { project, ...page },
    (a, r) => ({
      ...evidence(r),
      info: language(r).info,
      diagnostics: windowOf(language(r).diagnostics ?? [], a),
    }),
  );
  tool(
    "language_list_functions",
    "Page static language functions and code object declarations",
    { project, ...page },
    (a, r) => ({
      ...evidence(r),
      ...windowOf(
        language(r).functions.map(
          ({ instructions, cfg, pseudocode, constants, sourceLines, locals, exceptions, ...brief }) => brief,
        ),
        a,
      ),
    }),
  );
  tool(
    "language_get_records",
    "Page supported static language evidence with source or module offsets",
    {
      project,
      ...page,
      view: z.enum(groups),
      functionId: z
        .string()
        .regex(/^f[0-9]{1,8}$/)
        .optional(),
    },
    (a, r) => {
      const current = language(r);
      let records;
      if (["instructions", "control-flow", "pseudocode"].includes(a.view)) {
        if (!["wasm", "python", "jvm"].includes(current.info.kind))
          throw Error(
            "Instruction, pseudocode and control-flow rows require a Wasm, JVM or CPython snapshot",
          );
        const selected = current.functions.find(
          (row) => row.id === a.functionId,
        );
        if (!selected) throw Error("Choose a functionId in this project");
        if (a.view === "pseudocode" && current.info.kind === "jvm")
          throw Error("JVM pseudocode is unavailable");
        records =
          a.view === "instructions"
            ? selected.instructions
            : a.view === "pseudocode"
              ? (selected.pseudocode?.lines ?? [])
              : (selected.cfg?.edges ?? []);
      } else {
        records = current[a.view];
        if (!Array.isArray(records))
          throw Error(
            "This evidence view is unavailable for the selected language",
          );
      }
      return { ...evidence(r), ...windowOf(records, a) };
    },
  );
}

export function languageOutputSchemas(z) {
  const page = z.object({
    items: z.array(z.looseObject({})),
    total: z.int(),
    next: z.int().nullable(),
  });
  const meta = { provenance: z.string(), format: z.string() };
  return {
    language_get_info: z.object({
      ...meta,
      info: z.looseObject({}),
      diagnostics: page,
    }),
    language_list_functions: page.extend(meta),
    language_get_records: page.extend(meta),
  };
}
