export function installAtlas(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS atlas_inventory(" +
      "project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE," +
      "revision INTEGER NOT NULL,truncated INTEGER NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS atlas_function(" +
      "project TEXT NOT NULL REFERENCES atlas_inventory(project) ON DELETE CASCADE," +
      "address TEXT NOT NULL,name TEXT NOT NULL,normalized_name TEXT NOT NULL," +
      "architecture TEXT NOT NULL,digest TEXT NOT NULL,normalized_digest TEXT," +
      "PRIMARY KEY(project,address));" +
      "CREATE INDEX IF NOT EXISTS atlas_name ON atlas_function(normalized_name,project,address);" +
      "CREATE INDEX IF NOT EXISTS atlas_digest ON atlas_function(digest,architecture);" +
      "CREATE INDEX IF NOT EXISTS atlas_normalized ON atlas_function(normalized_digest,architecture);",
  );
}

export function indexAtlas(db, id) {
  const source = db
    .prepare(
      "SELECT report,report_revision FROM projects WHERE id=? AND approved=1",
    )
    .get(id);
  if (!source) throw Error("Indexing requires a locally approved project");
  const report = JSON.parse(source.report);
  if (report.lua || report.language || !report.info.architecture)
    throw Error("Atlas currently indexes native function inventories");
  const rows = report.functions.slice(0, 8192);
  const truncated = report.functions.length > rows.length;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT report_revision FROM projects WHERE id=? AND approved=1")
      .get(id);
    if (current?.report_revision !== source.report_revision)
      throw Error("Project changed while indexing");
    db.prepare("DELETE FROM atlas_inventory WHERE project=?").run(id);
    db.prepare("INSERT INTO atlas_inventory VALUES(?,?,?)").run(
      id,
      source.report_revision,
      Number(truncated),
    );
    const add = db.prepare("INSERT INTO atlas_function VALUES(?,?,?,?,?,?,?)");
    for (const row of rows) {
      const name = (row.demangledName ?? row.name).slice(0, 512);
      add.run(
        id,
        row.address,
        name,
        name.toLowerCase(),
        report.info.architecture,
        row.sha256,
        row.semantic?.normalizedDigest ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { project: id, indexed: rows.length, truncated };
}

const activeIndex =
  " FROM atlas_function f JOIN atlas_inventory i ON i.project=f.project" +
  " JOIN projects p ON p.id=i.project AND p.approved=1 AND p.report_revision=i.revision";
const publicColumns =
  "f.project, p.name AS binary, f.address, f.name, f.architecture, f.digest";
function resultPage(
  db,
  condition,
  parameters,
  a,
  itemExpression = publicColumns,
  itemParameters = [],
) {
  db.exec("BEGIN");
  try {
    const total = db
      .prepare("SELECT count(*) AS total" + activeIndex + condition)
      .get(...parameters).total;
    const items = db
      .prepare(
        "SELECT " +
          itemExpression +
          activeIndex +
          condition +
          " ORDER BY f.normalized_name,f.project,f.address LIMIT ? OFFSET ?",
      )
      .all(...itemParameters, ...parameters, a.limit, a.offset);
    db.exec("COMMIT");
    return {
      items,
      total,
      next: a.offset + items.length < total ? a.offset + items.length : null,
      provenance: "Locally indexed, currently approved GhostCore snapshots",
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function registerAtlasTools(
  tool,
  { db, project, address, z, findFunction },
) {
  const pagination = {
    offset: z.int().min(0).max(100000).default(0),
    limit: z.int().min(1).max(64).default(24),
  };
  tool(
    "atlas_search",
    "Search indexed native function names by prefix across approved projects",
    {
      prefix: z.string().min(1).max(128),
      ...pagination,
    },
    (a) => {
      const prefix = a.prefix.toLowerCase();
      const escaped = prefix.replace(
        /[\\%_]/g,
        (character) => "\\" + character,
      );
      return resultPage(
        db,
        " WHERE f.normalized_name LIKE ? ESCAPE '\\'",
        [escaped + "%"],
        a,
      );
    },
  );
  tool(
    "atlas_find_similar_functions",
    "Find indexed byte or modeled scalar fingerprints within the same architecture",
    {
      project,
      address,
      ...pagination,
    },
    (a, r) => {
      const target = findFunction(r, a.address);
      return resultPage(
        db,
        " WHERE f.project<>? AND f.architecture=? AND (f.digest=? OR f.normalized_digest=?)",
        [
          a.project,
          r.info.architecture,
          target.sha256,
          target.semantic?.normalizedDigest ?? null,
        ],
        a,
        publicColumns +
          ", CASE WHEN f.digest=? THEN 'bytes' ELSE 'scalar projection' END AS evidence",
        [target.sha256],
      );
    },
  );
}

export function atlasOutputSchemas(z) {
  const row = {
    project: z.string(),
    binary: z.string(),
    address: z.string(),
    name: z.string(),
    architecture: z.string(),
    digest: z.string(),
  };
  const result = (item) =>
    z.object({
      provenance: z.string(),
      items: z.array(item),
      total: z.int(),
      next: z.int().nullable(),
    });
  return {
    atlas_search: result(z.object(row)),
    atlas_find_similar_functions: result(
      z.object({ ...row, evidence: z.enum(["bytes", "scalar projection"]) }),
    ),
  };
}
