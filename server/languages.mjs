const bytecodeKinds = ["wasm", "python", "jvm"];
const functionViews = {
  instructions: { kinds: bytecodeKinds, rows: fn => fn.instructions },
  "control-flow": { kinds: bytecodeKinds, rows: fn => fn.cfg?.edges },
  pseudocode: { kinds: ["wasm", "python"], rows: fn => fn.pseudocode?.lines },
  "exception-handlers": { kinds: ["jvm", "python"], rows: fn => fn.exceptions },
  "local-variables": { kinds: ["jvm"], rows: fn => fn.locals },
  "source-lines": { kinds: ["jvm"], rows: fn => fn.sourceLines },
};

const groups = [
  "ast",
  "bindings",
  "references",
  "constants",
  "fields",
  "record-components",
  "transformations",
  "sections",
  "types",
  "imports",
  "exports",
  "diagnostics",
  ...Object.keys(functionViews),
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
      const view = functionViews[a.view];
      if (view) {
        if (!view.kinds.includes(current.info.kind))
          throw Error(current.info.kind + " does not support the " + a.view + " evidence view");
        const selected = current.functions.find(row => row.id === a.functionId);
        if (!selected) throw Error("Choose a functionId in this project");
        records = view.rows(selected) ?? [];
      } else {
        records = a.view === "record-components" && current.info.kind === "jvm"
          ? (current.recordComponents ?? []) : current[a.view];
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
