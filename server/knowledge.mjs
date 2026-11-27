import { createHash } from "node:crypto";

const version = 1;
const addressPattern = /^0x[0-9a-f]{1,16}$/i;
const provenance = "Indexed GhostCore snapshot observations";
const nodeKinds = [
  "binary",
  "function",
  "instruction",
  "symbol",
  "string",
  "library",
  "location",
  "value",
  "constant",
];
const relations = ["contains", "calls", "references", "defines", "depends-on"];
const limits = {
  functions: 8192,
  instructions: 32768,
  symbols: 4096,
  strings: 4096,
  libraries: 1024,
  references: 32768,
  values: 16384,
  edges: 131072,
};
const maxPageOffset = limits.edges;

export function installKnowledge(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_index(" +
      "project TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE," +
      "revision INTEGER NOT NULL, version INTEGER NOT NULL," +
      "architecture TEXT NOT NULL, limits TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS knowledge_node(" +
      "project TEXT NOT NULL REFERENCES knowledge_index(project) ON DELETE CASCADE," +
      "id TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, normalized TEXT NOT NULL," +
      "address TEXT, PRIMARY KEY(project,id));" +
      "CREATE TABLE IF NOT EXISTS knowledge_edge(" +
      "project TEXT NOT NULL, source TEXT NOT NULL, target TEXT NOT NULL," +
      "relation TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL," +
      "PRIMARY KEY(project,source,relation,target,at,detail)," +
      "FOREIGN KEY(project,source) REFERENCES knowledge_node(project,id) ON DELETE CASCADE," +
      "FOREIGN KEY(project,target) REFERENCES knowledge_node(project,id) ON DELETE CASCADE);" +
      "CREATE INDEX IF NOT EXISTS knowledge_label ON knowledge_node(project,normalized,id);" +
      "CREATE INDEX IF NOT EXISTS knowledge_address ON knowledge_node(project,address,id);" +
      "CREATE INDEX IF NOT EXISTS knowledge_literal ON knowledge_node(kind,normalized,project,id);" +
      "CREATE INDEX IF NOT EXISTS knowledge_incoming ON knowledge_edge(project,target,relation,source,at,detail);",
  );
}

function address(value) {
  return typeof value === "string" && addressPattern.test(value)
    ? "0x" + BigInt(value).toString(16)
    : null;
}

function display(value, limit = 512) {
  return typeof value === "string"
    ? value.toWellFormed().slice(0, limit).toWellFormed()
    : "";
}

function key(value) {
  return display(value).toLowerCase();
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex");
}

function valueId(fn, id) {
  return "value:" + fn + ":" + hash(id);
}

function observedConstant(value) {
  if (Number.isSafeInteger(value) && value >= 0)
    return "0x" + value.toString(16);
  return address(value);
}

function nativeRows(report, name) {
  return Array.isArray(report[name]) ? report[name] : [];
}

function buildIndex(report, binaryName, addNode, addEdge, architecture) {
  const clipped = new Set();
  const existing = new Set();
  const locations = new Map();
  const functions = [];
  const functionStarts = new Map();
  let edgeBudget = limits.edges;
  let remainingValues = limits.values;

  function bounded(source, name) {
    if (source.length > limits[name]) clipped.add(name);
    return source.slice(0, limits[name]);
  }

  function node(id, kind, label, location = null, primary = false) {
    if (!existing.has(id)) {
      const shown = display(label);
      addNode(id, kind, shown, key(shown), location);
      existing.add(id);
    }
    if (primary && location && !locations.has(location))
      locations.set(location, id);
    return id;
  }

  function edge(from, to, relation, at = null, detail = "") {
    if (!edgeBudget) {
      clipped.add("edges");
      return;
    }
    if (addEdge(from, to, relation, at ?? "", display(detail, 128)))
      edgeBudget--;
  }

  function containing(at) {
    const point = BigInt(at);
    let lower = 0;
    let upper = functions.length;
    while (lower < upper) {
      const middle = (lower + upper) >>> 1;
      if (functions[middle].start <= point) lower = middle + 1;
      else upper = middle;
    }
    const candidate = functions[lower - 1];
    if (candidate && point < candidate.end) return candidate.id;
    return null;
  }

  function location(at) {
    return (
      locations.get(at) ?? node("location:" + at, "location", at, at, true)
    );
  }

  node("binary", "binary", binaryName + " (" + architecture + ")");
  for (const row of bounded(nativeRows(report, "functions"), "functions")) {
    const at = address(row.address);
    const end = address(row.end);
    if (!at || !end || BigInt(end) <= BigInt(at) || functionStarts.has(at))
      continue;
    const id = node(
      "function:" + at,
      "function",
      row.demangledName ?? row.name,
      at,
      true,
    );
    edge("binary", id, "contains", at, "snapshot-function");
    functionStarts.set(at, id);
    functions.push({ id, start: BigInt(at), end: BigInt(end), at, row });
  }
  functions.sort((one, two) =>
    one.start < two.start ? -1 : one.start > two.start ? 1 : 0,
  );

  for (const row of bounded(nativeRows(report, "strings"), "strings")) {
    const at = address(row.address);
    if (!at || typeof row.text !== "string") continue;
    const id = node("string:" + at, "string", row.text, at, true);
    edge("binary", id, "contains", at, "decoded-string");
  }
  for (const row of bounded(nativeRows(report, "symbols"), "symbols")) {
    const at = address(row.address);
    const name = display(row.name);
    if (!name) continue;
    const kind = display(row.kind, 64);
    const id = node(
      "symbol:" + hash(JSON.stringify([at, row.name, kind])),
      "symbol",
      name,
      at,
      true,
    );
    edge("binary", id, "contains", at, "snapshot-symbol");
    if (at && functionStarts.has(at))
      edge(
        id,
        functionStarts.get(at),
        "references",
        at,
        "symbol-at-function-start",
      );
  }
  for (const library of bounded(nativeRows(report, "libraries"), "libraries")) {
    if (typeof library !== "string" || !library) continue;
    const id = node("library:" + hash(library), "library", library);
    edge("binary", id, "depends-on", null, "listed-library");
  }

  const instructions = new Map();
  for (const row of bounded(
    nativeRows(report, "instructions"),
    "instructions",
  )) {
    const at = address(row.address);
    if (!at) continue;
    const id = node(
      "instruction:" + at,
      "instruction",
      display(row.mnemonic, 64) +
        (row.operands ? " " + display(row.operands, 447) : ""),
      at,
      true,
    );
    instructions.set(at, id);
    edge(containing(at) ?? "binary", id, "contains", at, "decoded-instruction");
  }

  for (const row of bounded(nativeRows(report, "xrefs"), "references")) {
    const from = address(row.from);
    const to = address(row.to);
    if (!from || !to) continue;
    const source = instructions.get(from) ?? location(from);
    const detail = display(row.kind, 64) || "snapshot-reference";
    const target = location(to);
    edge(source, target, "references", from, detail);
    if (detail === "call")
      edge(containing(from) ?? source, target, "calls", from, "direct-call");
  }

  for (const fn of functions) {
    const ssa = fn.row.semantic?.ssa;
    if (!Array.isArray(ssa)) continue;
    const rows = ssa.slice(0, remainingValues);
    remainingValues -= rows.length;
    if (ssa.length > rows.length) clipped.add("values");
    const values = new Map();
    for (const row of rows) {
      const at = address(row.address);
      if (!at || typeof row.id !== "string" || !row.id) continue;
      const id = node(valueId(fn.at, row.id), "value", row.id, at);
      values.set(row.id, { id, at });
      // Live SSA input and phi nodes are model constructs, not decoded writes.
      if (row.op !== "input" && row.op !== "phi" && instructions.has(at))
        edge(instructions.get(at), id, "defines", at, "modeled-ssa-definition");
      edge(fn.id, id, "contains", at, "modeled-ssa-value");

      const literal = observedConstant(row.constant);
      if (literal) {
        const constant = node(
          "constant:" + fn.at + ":" + hash(row.id),
          "constant",
          literal,
          at,
        );
        edge(id, constant, "depends-on", at, "modeled-constant-value");
      }
    }
    for (const row of rows) {
      const current = values.get(row.id);
      if (!current || !Array.isArray(row.operands)) continue;
      for (const operand of row.operands) {
        const target = values.get(operand);
        if (target)
          edge(
            current.id,
            target.id,
            "depends-on",
            current.at,
            "modeled-ssa-operand",
          );
      }
    }
  }

  return {
    nodes: existing.size,
    edges: limits.edges - edgeBudget,
    clipped: Array.from(clipped).sort(),
  };
}

export function indexKnowledge(db, project) {
  const before = db
    .prepare(
      "SELECT report, report_revision, name FROM projects WHERE id=? AND approved=1",
    )
    .get(project);
  if (!before) throw Error("Indexing requires an approved project");
  const report = JSON.parse(before.report);
  if (
    report.lua ||
    report.language ||
    typeof report.info?.architecture !== "string"
  )
    throw Error("The knowledge index currently accepts native snapshots");
  const architecture = report.info.architecture;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db
      .prepare("SELECT report_revision FROM projects WHERE id=? AND approved=1")
      .get(project);
    if (current?.report_revision !== before.report_revision)
      throw Error("Project changed while preparing the knowledge index");
    db.prepare("DELETE FROM knowledge_index WHERE project=?").run(project);
    db.prepare("INSERT INTO knowledge_index VALUES (?,?,?,?,?)").run(
      project,
      before.report_revision,
      version,
      architecture,
      "[]",
    );
    const insertNode = db.prepare(
      "INSERT INTO knowledge_node VALUES (?,?,?,?,?,?)",
    );
    const insertEdge = db.prepare(
      "INSERT INTO knowledge_edge VALUES (?,?,?,?,?,?)" +
        " ON CONFLICT(project,source,relation,target,at,detail) DO NOTHING",
    );
    const result = buildIndex(
      report,
      before.name,
      (...row) => insertNode.run(project, ...row),
      (...row) => insertEdge.run(project, ...row).changes > 0,
      architecture,
    );
    db.prepare("UPDATE knowledge_index SET limits=? WHERE project=?").run(
      JSON.stringify(result.clipped),
      project,
    );
    db.exec("COMMIT");
    return {
      project,
      revision: before.report_revision,
      architecture,
      ...result,
    };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const active =
  "knowledge_index i JOIN projects p ON p.id=i.project" +
  " AND p.approved=1 AND p.report_revision=i.revision";

function indexDetails(db, project) {
  const row = db
    .prepare(
      "SELECT i.revision,i.architecture,i.limits FROM " +
        active +
        " WHERE i.project=? AND i.version=?",
    )
    .get(project, version);
  if (!row) throw Error("No knowledge index for the current approved snapshot");
  return { ...row, limits: JSON.parse(row.limits), provenance };
}

function read(db, fn) {
  db.exec("BEGIN");
  try {
    const data = fn();
    db.exec("COMMIT");
    return data;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// BINARY collation preserves Unicode scalar order in UTF-8. A range uses
// SQLite's prefix index without interpreting '%' or '_' as wildcards.
function prefixRange(prefix, column, where, params) {
  const first = key(prefix);
  if (!first) return;
  where.push(column + ">=?");
  params.push(first);
  const letters = Array.from(first);
  while (letters.length) {
    let next = letters.pop().codePointAt(0) + 1;
    if (next > 0x10ffff) continue;
    if (next === 0xd800) next = 0xe000;
    where.push(column + "<?");
    params.push(letters.join("") + String.fromCodePoint(next));
    break;
  }
}

function page(db, select, from, where, params, order, { offset, limit }) {
  const query = " FROM " + from + " WHERE " + where.join(" AND ");
  const items = db
    .prepare(
      "SELECT " + select + query + " ORDER BY " + order + " LIMIT ? OFFSET ?",
    )
    .all(...params, limit, offset);
  const total = db
    .prepare("SELECT count(*) AS total" + query)
    .get(...params).total;
  return {
    items,
    total,
    next: offset + items.length < total ? offset + items.length : null,
  };
}

const nodeColumns = "id,kind,label,address";
const edgeColumns =
  "source,target,relation, NULLIF(at,'') AS evidenceAddress, detail";

export function knowledgeQuery(db, a) {
  return read(db, () => {
    const details = indexDetails(db, a.project);
    const where = ["project=?"];
    const params = [a.project];
    if (a.kind) {
      where.push("kind=?");
      params.push(a.kind);
    }
    if (a.address) {
      where.push("address=?");
      params.push(address(a.address));
    }
    prefixRange(a.prefix, "normalized", where, params);
    return {
      ...details,
      ...page(
        db,
        nodeColumns,
        "knowledge_node",
        where,
        params,
        "normalized,id",
        a,
      ),
    };
  });
}

function lookup(db, project, id) {
  const row = db
    .prepare(
      "SELECT " + nodeColumns + " FROM knowledge_node WHERE project=? AND id=?",
    )
    .get(project, id);
  if (!row) throw Error("Unknown knowledge node in the current index");
  return row;
}

function edgeFilter(project, node, direction, relation) {
  const where = [
    "project=?",
    direction === "outgoing" ? "source=?" : "target=?",
  ];
  const params = [project, node];
  if (relation) {
    where.push("relation=?");
    params.push(relation);
  }
  return { where, params };
}

export function knowledgeRelationships(db, a) {
  return read(db, () => {
    const details = indexDetails(db, a.project);
    const node = lookup(db, a.project, a.node);
    const order = "source,relation,target,at,detail";
    if (a.direction === "both") {
      const out = edgeFilter(a.project, a.node, "outgoing", a.relation);
      const incoming = edgeFilter(a.project, a.node, "incoming", a.relation);
      // Two indexed ranges avoid scanning all edges in the project. The
      // second arm excludes self-edges already returned by the first.
      const select =
        "SELECT source,target,relation,at,detail FROM knowledge_edge WHERE ";
      const union =
        "(" +
        select +
        out.where.join(" AND ") +
        " UNION ALL " +
        select +
        incoming.where.join(" AND ") +
        " AND source<>?)";
      const results = page(
        db,
        edgeColumns,
        union,
        ["1"],
        [...out.params, ...incoming.params, a.node],
        order,
        a,
      );
      return { ...details, node, ...results };
    }
    const { where, params } = edgeFilter(
      a.project,
      a.node,
      a.direction,
      a.relation,
    );
    return {
      ...details,
      node,
      ...page(db, edgeColumns, "knowledge_edge", where, params, order, a),
    };
  });
}

export function knowledgeTrace(db, a) {
  return read(db, () => {
    const details = indexDetails(db, a.project);
    const root = lookup(db, a.project, a.node);
    const visited = new Map([[root.id, { node: root, depth: 0, via: null }]]);
    const queue = [root.id];
    let edgeBudget = 512;
    let truncated = false;
    for (const id of queue) {
      const { depth } = visited.get(id);
      const { where, params } = edgeFilter(
        a.project,
        id,
        a.direction,
        a.relation,
      );
      const query = " FROM knowledge_edge WHERE " + where.join(" AND ");
      if (depth === a.depth) {
        // Boundary edges only truncate the reachable-node set when they lead
        // to a new node. Cycles and duplicate evidence are already represented.
        const neighbor = a.direction === "outgoing" ? "target" : "source";
        const plus = db
          .prepare(
            "SELECT DISTINCT " +
              neighbor +
              " AS id" +
              query +
              " ORDER BY " +
              neighbor +
              " LIMIT 129",
          )
          .all(...params);
        if (plus.some((row) => !visited.has(row.id))) truncated = true;
        continue;
      }
      const rows = db
        .prepare(
          "SELECT " +
            edgeColumns +
            query +
            " ORDER BY source,relation,target,at,detail LIMIT ?",
        )
        .all(...params, edgeBudget + 1);
      for (const edge of rows) {
        if (!edgeBudget) {
          truncated = true;
          break;
        }
        edgeBudget--;
        const next = a.direction === "outgoing" ? edge.target : edge.source;
        if (visited.has(next)) continue;
        if (visited.size >= a.maxNodes) {
          truncated = true;
          break;
        }
        visited.set(next, {
          node: lookup(db, a.project, next),
          depth: depth + 1,
          via: edge,
        });
        queue.push(next);
      }
      if (!edgeBudget && truncated) break;
    }
    const nodes = Array.from(visited.values());
    const items = nodes.slice(a.offset, a.offset + a.limit);
    return {
      ...details,
      root: root.id,
      relation: a.relation,
      direction: a.direction,
      items,
      total: nodes.length,
      next:
        a.offset + items.length < nodes.length ? a.offset + items.length : null,
      depthLimit: a.depth,
      nodeLimit: a.maxNodes,
      edgeLimit: 512,
      truncated,
    };
  });
}

export function searchLiterals(db, a) {
  return read(db, () => {
    const where = ["i.version=?", "n.kind=?"];
    const params = [version, a.kind];
    if (a.project) {
      indexDetails(db, a.project);
      where.push("n.project=?");
      params.push(a.project);
    }
    prefixRange(a.prefix, "n.normalized", where, params);
    const items = db
      .prepare(
        "SELECT n.project,p.name AS binary,i.revision,i.architecture,n.id,n.kind,n.label,n.address FROM " +
          active +
          " JOIN knowledge_node n ON n.project=i.project WHERE " +
          where.join(" AND ") +
          " ORDER BY n.normalized,n.project,n.id LIMIT ? OFFSET ?",
      )
      .all(...params, a.limit, a.offset);
    // No aggregate count or lookahead across projects. The next read confirms
    // that a full page has a continuation under that request's live grants.
    return {
      items,
      next:
        items.length === a.limit && a.offset + a.limit <= maxPageOffset
          ? a.offset + a.limit
          : null,
      provenance,
    };
  });
}

export function revalidateKnowledge(db, name, args, data) {
  if (!name.startsWith("knowledge_") && name !== "atlas_search_literals")
    return;
  const rows =
    name === "atlas_search_literals"
      ? data.items
      : [{ project: args.project, revision: data.revision }];
  const current = db.prepare(
    "SELECT i.revision FROM " + active + " WHERE i.project=? AND i.version=?",
  );
  const projects = new Map(rows.map((row) => [row.project, row.revision]));
  for (const [project, revision] of projects) {
    if (current.get(project, version)?.revision !== revision)
      throw Error("Knowledge index changed or project access was revoked");
  }
}

export function registerKnowledgeTools(tool, { db, project, z }) {
  const pagination = {
    offset: z.int().min(0).max(maxPageOffset).default(0),
    limit: z.int().min(1).max(64).default(24),
  };
  const node = z
    .string()
    .min(1)
    .max(96)
    .regex(/^[a-zA-Z0-9:_]+$/);
  const prefix = z.string().max(128).default("");
  tool(
    "knowledge_query",
    "Page observed nodes in an approved native project knowledge index",
    {
      project,
      kind: z.enum(nodeKinds).optional(),
      address: z.string().regex(addressPattern).optional(),
      prefix,
      ...pagination,
    },
    (a) => knowledgeQuery(db, a),
  );
  tool(
    "knowledge_get_relationships",
    "Read indexed relationships with static evidence addresses",
    {
      project,
      node,
      relation: z.enum(relations).optional(),
      direction: z.enum(["incoming", "outgoing", "both"]).default("both"),
      ...pagination,
    },
    (a) => knowledgeRelationships(db, a),
  );
  tool(
    "knowledge_trace_dependencies",
    "Traverse bounded observed relationships within one approved snapshot",
    {
      project,
      node,
      relation: z.enum(relations).default("calls"),
      direction: z.enum(["incoming", "outgoing"]).default("outgoing"),
      depth: z.int().min(0).max(8).default(4),
      maxNodes: z.int().min(1).max(128).default(64),
      ...pagination,
    },
    (a) => knowledgeTrace(db, a),
  );
  tool(
    "atlas_search_literals",
    "Search indexed decoded strings or modeled constants in currently approved native snapshots",
    {
      project: project.optional(),
      kind: z.enum(["string", "constant"]),
      prefix: z.string().min(1).max(128),
      ...pagination,
    },
    (a) => searchLiterals(db, a),
  );
}

export function knowledgeOutputSchemas(z) {
  const nodeShape = {
    id: z.string(),
    kind: z.enum(nodeKinds),
    label: z.string(),
    address: z.string().nullable(),
  };
  const node = z.object(nodeShape);
  const edge = z.object({
    source: z.string(),
    target: z.string(),
    relation: z.enum(relations),
    evidenceAddress: z.string().nullable(),
    detail: z.string(),
  });
  const details = {
    revision: z.int(),
    architecture: z.string(),
    limits: z.array(z.string()),
    provenance: z.string(),
  };
  const pageShape = (item) => ({
    items: z.array(item),
    total: z.int(),
    next: z.int().nullable(),
    ...details,
  });
  return {
    knowledge_query: z.object(pageShape(node)),
    knowledge_get_relationships: z.object({ ...pageShape(edge), node }),
    knowledge_trace_dependencies: z.object({
      ...pageShape(z.object({ node, depth: z.int(), via: edge.nullable() })),
      root: z.string(),
      relation: z.enum(relations),
      direction: z.enum(["incoming", "outgoing"]),
      depthLimit: z.int(),
      nodeLimit: z.int(),
      edgeLimit: z.int(),
      truncated: z.boolean(),
    }),
    atlas_search_literals: z.object({
      items: z.array(
        z.object({
          ...nodeShape,
          project: z.string(),
          binary: z.string(),
          revision: z.int(),
          architecture: z.string(),
        }),
      ),
      next: z.int().nullable(),
      provenance: z.string(),
    }),
  };
}
