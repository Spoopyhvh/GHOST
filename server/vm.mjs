import { inspectImage, translateImage } from "../Sources/GhostVM/image.mjs";

export function mapProject(db, project, report, options) {
  const row = db
    .prepare("SELECT length(source) AS bytes FROM projects WHERE id=?")
    .get(project);
  if (!row) throw Error("Project unavailable");
  return inspectImage(report, row.bytes, options);
}

export function registerVMTools(
  tool,
  { db, project, address, page, z, windowOf },
) {
  const options = {
    project,
    pageSize: z.union([z.literal(4096), z.literal(16384)]).default(4096),
  };
  tool(
    "vm_get_memory_map",
    "Page static planned image regions with W^X and range diagnostics",
    { ...options, ...page },
    (a, report) => {
      const { items, diagnostics, ...plan } = mapProject(
        db,
        a.project,
        report,
        a,
      );
      return {
        ...plan,
        conflictCount: diagnostics.length,
        ...windowOf(items, a),
      };
    },
  );
  tool(
    "vm_translate_image_address",
    "Resolve a bounded image virtual range to its captured file backing or zero fill",
    { ...options, address, length: z.int().min(1).max(4096).default(1) },
    (a, report) => ({
      scope: "Static image translation",
      ...translateImage(
        mapProject(db, a.project, report, a),
        a.address,
        a.length,
      ),
    }),
  );
}

export function vmOutputSchemas(z) {
  return {
    vm_get_memory_map: z.looseObject({
      provenance: z.string(),
      format: z.string(),
      mappedBytes: z.int(),
      conflictCount: z.int(),
      items: z.array(
        z.looseObject({
          address: z.string(),
          status: z.string(),
          problems: z.array(z.string()),
        }),
      ),
      total: z.int(),
      next: z.int().nullable(),
    }),
    vm_translate_image_address: z.looseObject({
      scope: z.string(),
      status: z.string(),
      fileOffset: z.string().nullable(),
    }),
  };
}
