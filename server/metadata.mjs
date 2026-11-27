export function registerMetadataTools(tool, { project, page, z, windowOf }) {
  tool(
    "get_native_metadata",
    "Page observed Mach-O metadata sections, Objective-C name pools or linkedit descriptors.",
    {
      project,
      ...page,
      view: z
        .enum(["sections", "selectors", "classNames", "linkedit"])
        .default("sections"),
    },
    (a, report) => {
      const metadata = report.metadata;
      return {
        format: report.info.format,
        view: a.view,
        status:
          metadata?.status ??
          (report.info.format === "Mach-O 64"
            ? "legacy snapshot"
            : "unsupported format"),
        provenance: "GhostCore static Mach-O section and load command analysis",
        limitations: [
          "Name pools record stored strings only. They do not establish selector-to-class associations.",
          "Swift, DWARF and unwind observations describe sections. Chained fixup results describe headers only.",
        ],
        stringPoolsTruncated: metadata?.stringPoolsTruncated ?? false,
        malformedOrOverlongStrings: metadata?.malformedOrOverlongStrings ?? 0,
        loadCommandsTruncated: metadata?.loadCommandsTruncated ?? false,
        ...windowOf(metadata?.[a.view] ?? [], a),
      };
    },
  );
}
