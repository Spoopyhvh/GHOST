import { correlateLuaSource } from "../Sources/GhostLua/correlate.mjs";
export function registerLuaTools(
  tool,
  { project, page, z, windowOf, load, db },
) {
  const fn = z.string().regex(/^f[0-9]{1,8}$/);
  const listing = { project, ...page };
  const selected = { ...listing, functionId: fn };
  const lua = (r) => {
    if (!r.lua) throw Error("Choose an approved Lua project");
    return r.lua;
  };
  const prototype = (r, id) => {
    const f = lua(r).functions?.find((row) => row.id === id);
    if (!f) throw Error("Unknown Lua function");
    return f;
  };
  const metadata = (r) => ({
    version: lua(r).info.version ?? null,
    kind: lua(r).info.kind,
    provenance: "GhostLua static analysis",
  });
  function rows(name, description, shape, read) {
    tool("lua_" + name, description, shape, (a, r) => ({
      ...metadata(r),
      ...windowOf(read(a, r) ?? [], a),
    }));
  }
  tool(
    "lua_get_info",
    "Describe the static Lua snapshot and page diagnostics",
    listing,
    (a, r) => ({
      ...metadata(r),
      info: lua(r).info,
      diagnostics: windowOf(lua(r).diagnostics ?? [], a),
    }),
  );
  const brief = ({
    constants,
    instructions,
    cfg,
    pseudocode,
    upvalues,
    locals,
    ...info
  }) => info;
  rows("list_functions", "Page Lua function prototypes", listing, (_, r) =>
    lua(r).functions?.map(brief),
  );
  tool(
    "lua_get_function",
    "Read a Lua function prototype",
    { project, functionId: fn },
    (a, r) => ({
      ...metadata(r),
      function: brief(prototype(r, a.functionId)),
    }),
  );
  rows(
    "get_ast",
    "Page parent-linked Lua source syntax nodes",
    listing,
    (_, r) => lua(r).ast,
  );
  rows(
    "disassemble",
    "Page decoded VM instructions in one Lua bytecode function",
    selected,
    (a, r) => prototype(r, a.functionId).instructions,
  );
  rows(
    "decompile",
    "Page proven or unresolved Lua bytecode reconstruction statements",
    selected,
    (a, r) => prototype(r, a.functionId).pseudocode?.lines,
  );
  rows(
    "get_constants",
    "Page Lua constants and their provenance",
    selected,
    (a, r) =>
      prototype(r, a.functionId).constants ??
      lua(r).constants?.filter((row) => row.function === a.functionId),
  );
  rows(
    "get_upvalues",
    "Page Lua upvalue descriptors",
    selected,
    (a, r) => prototype(r, a.functionId).upvalues,
  );
  tool(
    "lua_get_cfg",
    "Page Lua control-flow nodes and their outgoing edges",
    selected,
    (a, r) => {
      const cfg = prototype(r, a.functionId).cfg ?? {};
      const nodes = windowOf(cfg.nodes ?? [], a);
      const ids = new Set(
        nodes.items.flatMap((n) =>
          [n.id, n.pc, n.start].filter((v) => v != null),
        ),
      );
      return {
        ...metadata(r),
        ...nodes,
        edges: (cfg.edges ?? []).filter((e) => ids.has(e.from)),
      };
    },
  );
  rows(
    "get_call_graph",
    "Page statically resolved or unresolved Lua call sites",
    listing,
    (_, r) => lua(r).callGraph,
  );
  rows(
    "get_xrefs",
    "Page Lua binding or constant references",
    listing,
    (_, r) => lua(r).xrefs,
  );
  rows(
    "get_simplified_source",
    "Page source lines after conservative static edits",
    listing,
    (_, r) =>
      lua(r)
        .simplifiedSource?.split(/\r\n|\n\r|[\r\n]/)
        .map((text, index) => ({ line: index + 1, text })),
  );
  rows(
    "get_transformation_log",
    "Page source edits with justification and input span",
    listing,
    (_, r) => lua(r).transformations,
  );
  tool(
    "lua_correlate_source",
    "Page candidate correlations based on compiler line tables and source structure",
    { ...listing, other: project, functionId: fn.optional() },
    (a, r) => {
      const source = db
        .prepare("SELECT name FROM projects WHERE id=? AND approved=1")
        .get(a.project);
      return correlateLuaSource(r, load(a.other), {
        ...a,
        sourceName: source?.name ?? null,
      });
    },
  );
}
