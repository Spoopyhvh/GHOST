const bytecodeKinds = ["wasm", "python", "jvm", "jar"];
const functionViews = {
  instructions: { kinds: bytecodeKinds, rows: fn => fn.instructions },
  "control-flow": { kinds: bytecodeKinds, rows: fn => fn.cfg?.edges },
  pseudocode: { kinds: ["wasm", "python"], rows: fn => fn.pseudocode?.lines },
  "exception-handlers": { kinds: ["jvm", "jar", "python"], rows: fn => fn.exceptions },
  "local-variables": { kinds: ["jvm", "jar"], rows: fn => fn.locals },
  "source-lines": { kinds: ["jvm", "jar"], rows: fn => fn.sourceLines },
};

const groups = [
  "ast",
  "bindings",
  "references",
  "constants",
  "fields",
  "classes",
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
        "Choose an approved JavaScript, Python, JVM, JAR or WebAssembly project",
      );
    return report.language;
  }
  const evidence = (r) => ({
    provenance: r.info.decoder,
    format: r.info.format,
  });
  tool(
    "language_get_info",
    "Inspect JavaScript, Python, JVM, JAR or WebAssembly reader metadata and diagnostics",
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
    { project, ...page, query: z.string().min(1).max(256).optional() },
    (a, r) => {
      const query = a.query?.toLowerCase();
      const functions = language(r).functions.filter(fn => !query ||
        [fn.owner, fn.memberPath, fn.name, fn.descriptor, fn.qualifiedName, fn.owner && fn.owner.replaceAll("/", ".") + "." + fn.name]
          .some(value => value?.toLowerCase().includes(query)));
      const page = windowOf(functions, a);
      return { ...evidence(r), ...page, items: page.items.map(
        ({ instructions, cfg, pseudocode, constants, sourceLines, locals, exceptions, ...brief }) => brief,
      ) };
    },
  );
  tool(
    "language_get_records",
    "Page supported static language evidence with source or module offsets",
    {
      project,
      ...page,
      view: z.enum(groups),
      classId: z.string().regex(/^c[0-9]{1,8}$/).optional(),
      functionId: z
        .string()
        .regex(/^f[0-9]{1,8}$/)
        .optional(),
    },
    (a, r) => {
      const current = language(r);
      let records;
      let member;
      if (a.classId) {
        member = current.classes?.find(row => row.id === a.classId);
        if (!member) throw Error("Choose a classId in this archive");
      }
      const view = functionViews[a.view];
      if (view) {
        if (!view.kinds.includes(current.info.kind))
          throw Error(current.info.kind + " does not support the " + a.view + " evidence view");
        const selected = current.functions.find(row => row.id === a.functionId);
        if (!selected) throw Error("Choose a functionId in this project");
        if (current.info.kind === "jar") {
          if (member && selected.classId !== member.id) throw Error("Method belongs to a different archive entry");
          member ??= current.classes.find(row => row.id === selected.classId);
        }
        records = view.rows(selected) ?? [];
      } else {
        records = a.view === "record-components" && ["jvm", "jar"].includes(current.info.kind)
          ? (current.recordComponents ?? []) : current[a.view];
        if (!Array.isArray(records))
          throw Error(
            "This evidence view is unavailable for the selected language",
          );
      }
      if (member && !view) {
        records = records.filter(row => (a.view === "classes" ? row.id : row.classId) === member.id);
      }
      return { ...evidence(r), ...windowOf(records, a),
        ...(member && { classId: member.id, memberPath: member.path }) };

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
    language_get_records: page.extend({ ...meta, classId: z.string().optional(), memberPath: z.string().optional() }),
  };
}
