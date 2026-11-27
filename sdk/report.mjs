const groups = {
  functions: (report) => report.lua?.functions ?? report.functions,
  sections: (report) => report.sections,
  symbols: (report) => report.symbols,
  luaConstants: (report) =>
    report.lua?.constants ??
    report.lua?.functions?.flatMap((fn) => fn.constants ?? []),
};
const fields = new Set([
  "address",
  "end",
  "name",
  "kind",
  "type",
  "id",
  "parent",
  "line",
  "size",
  "provenance",
  "confidence",
  "sha256",
  "segment",
  "raw",
  "value",
  "offset",
]);

export function reportExtension(report, descriptor) {
  const rule = descriptor?.report;
  if (
    descriptor?.apiVersion !== 1 ||
    descriptor?.kind !== "report" ||
    !/^[a-z][a-z0-9.-]{0,63}$/.test(descriptor?.id ?? "") ||
    !Object.hasOwn(groups, rule?.select ?? "") ||
    !Array.isArray(rule.fields) ||
    !rule.fields.length ||
    rule.fields.length > fields.size ||
    new Set(rule.fields).size !== rule.fields.length ||
    rule.fields.some((field) => !fields.has(field)) ||
    !Number.isInteger(rule.limit) ||
    rule.limit < 1 ||
    rule.limit > 256
  )
    throw Error(
      "Invalid report extension or incompatible API version (expected 1)",
    );
  const selected = groups[rule.select](report) ?? [];
  return {
    extension: descriptor.id,
    apiVersion: 1,
    group: rule.select,
    total: selected.length,
    rows: selected.slice(0, rule.limit).map((item) =>
      Object.fromEntries(
        rule.fields.map((field) => {
          const value = item[field];
          return [
            field,
            typeof value === "string"
              ? value.slice(0, 4096)
              : ["number", "boolean"].includes(typeof value)
                ? value
                : null,
          ];
        }),
      ),
    ),
    provenance: "Ghost snapshot",
  };
}

export function extensionInfo() {
  return {
    apiVersion: 1,
    kinds: ["report"],
    groups: Object.keys(groups),
    fields: Array.from(fields),
    provenance: "Ghost local extension API",
  };
}
