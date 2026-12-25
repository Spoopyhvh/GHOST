import { hasUnverifiedSwitch } from "../Sources/GhostIntelligence/signatures.mjs";
import { requireSameEngine } from "./engine-revision.mjs";
import { writeApprovedNote } from "./privacy.mjs";
import { diffIntervals } from "./diff.mjs";
// Results from GhostCore's versioned snapshot. Older rows are readable as-is.
export function registerAnalysisTools(
  tool,
  { project, address, page, text, z, windowOf, findFunction, small, db, load },
) {
  const at = { project, address },
    listing = { ...at, ...page };
  const semantic = (f) =>
    f.semantic ?? {
      status: "legacy",
      limitations: [
        "This snapshot predates whole-function analysis. Re-import its binary locally to compute the new fields.",
      ],
    };
  function context(f) {
    const s = semantic(f);
    return {
      function: f.address,
      status: s.status,
      provenance: "GhostCore semantic pass",
      confidence:
        s.status === "modeled"
          ? "modeled integer projection"
          : "partial evidence",
      valueBits: s.valueBits ?? (s.status === "modeled" ? 32 : null),
      limitations: s.limitations ?? [],
    };
  }
  for (const [name, key, description] of [
    [
      "get_ir",
      "ir",
      "Page source-addressed operations and explicit unresolved instructions.",
    ],
    [
      "get_ssa",
      "ssa",
      "Page versioned scalar definitions, phi inputs and exact constants. Full-width constants use hexadecimal strings.",
    ],
    [
      "get_dominators",
      "dominators",
      "Page immediate dominator and postdominator parents on observed intraprocedural edges.",
    ],
    [
      "get_decompilation_diagnostics",
      "diagnostics",
      "Page reasons the whole-function model is incomplete.",
    ],
  ]) {
    tool(name, description, listing, (a, r) => {
      const f = findFunction(r, a.address);
      return { ...context(f), ...windowOf(semantic(f)[key] ?? [], a) };
    });
  }
  tool(
    "get_loop_analysis",
    "Page natural loops or strongly connected components on the observed CFG.",
    { ...listing, view: z.enum(["loops", "components"]).default("loops") },
    (a, r) => {
      const f = findFunction(r, a.address);
      return {
        ...context(f),
        view: a.view,
        ...windowOf(semantic(f)[a.view] ?? [], a),
      };
    },
  );
  tool(
    "get_dataflow",
    "Page block liveness or definition-use edges.",
    { ...listing, view: z.enum(["liveness", "def_use"]).default("liveness") },
    (a, r) => {
      const f = findFunction(r, a.address);
      return {
        ...context(f),
        view: a.view,
        ...windowOf(
          semantic(f)[a.view === "liveness" ? "liveness" : "references"] ?? [],
          a,
        ),
      };
    },
  );
  tool(
    "get_variable_references",
    "Find reads of SSA definitions for one exact register or stack-slot name.",
    { ...listing, variable: text },
    (a, r) => {
      const f = findFunction(r, a.address),
        s = semantic(f),
        ids = new Set(
          (s.ssa ?? [])
            .filter((x) => x.register === a.variable)
            .map((x) => x.id),
        );
      return {
        ...context(f),
        ...windowOf(
          (s.references ?? []).filter((x) => ids.has(x.definition)),
          a,
        ),
      };
    },
  );
  function debugRows(id, category, owner, { offset = 0, limit = 64 } = {}) {
    const where =
      " FROM debug_entities WHERE project=? AND category=?" +
      (owner ? " AND owner=?" : "");
    const args = owner ? [id, category, owner] : [id, category];
    const total = db.prepare("SELECT count(*) AS n" + where).get(...args).n;
    const items = db
      .prepare("SELECT data" + where + " ORDER BY rowid LIMIT ? OFFSET ?")
      .all(...args, limit, offset)
      .map((r) => JSON.parse(r.data));
    return {
      items,
      total,
      next: offset + items.length < total ? offset + items.length : null,
    };
  }
  tool(
    "list_structures",
    "Page attached DWARF structure/class declarations or members of one declaration.",
    { project, structureId: address.optional(), ...page },
    (a) => ({
      provenance: "UUID-matched DWARF declarations",
      limitations: [
        "Offsets using DWARF expressions and bit-field layouts are unresolved.",
      ],
      ...debugRows(
        a.project,
        a.structureId ? "member" : "structure",
        a.structureId,
        a,
      ),
    }),
  );
  function assigned(id, va, key) {
    return (
      db
        .prepare(
          "SELECT text FROM notes WHERE project=? AND address=? AND kind=?",
        )
        .get(id, va, key)?.text ?? null
    );
  }
  function types(f) {
    const widths = new Map(
      (semantic(f).ssa ?? []).map((x) => [x.register, x.width]),
    );
    return [...widths.keys()].sort().map((name) => ({
      name,
      bits: widths.get(name),
      signedness: "undetermined",
      storage: name.startsWith("stack_")
        ? "stack"
        : name.startsWith("cmp_")
          ? "comparison operand"
          : "register",
    }));
  }
  tool(
    "get_inferred_types",
    "Page width and storage evidence with user-assigned type annotations.",
    listing,
    (a, r) => {
      const f = findFunction(r, a.address),
        p = windowOf(types(f), a);
      p.items = p.items.map((t) => ({
        ...t,
        userType: assigned(a.project, f.address, "type:" + t.name),
      }));
      return { ...context(f), ...p };
    },
  );
  tool(
    "get_function_signature",
    "Return observed input carriers and return projection with any user declaration.",
    listing,
    (a, r) => {
      const f = findFunction(r, a.address),
        s = semantic(f);
      return {
        ...context(f),
        abi: r.info.abiHint,
        debugDeclaration:
          debugRows(a.project, "function", f.address).items[0] ?? null,
        debugParameters: debugRows(a.project, "parameter", f.address, a),
        ...(hasUnverifiedSwitch(f) ? { inputs: [], valueBits: null } : { inputs: s.inputs ?? [] }),
        returnProjection:
          s.status === "modeled" &&
          s.ir?.some((i) => i.op === "return" && i.reachable)
            ? s.valueBits === 64
              ? "64 bits"
              : "low 32 bits"
            : null,
        userDeclaration: assigned(a.project, f.address, "signature"),
      };
    },
  );
  tool(
    "get_analysis_confidence",
    "Describe function-start evidence, modeled operations and omissions.",
    at,
    (a, r) => {
      const f = findFunction(r, a.address),
        ir = semantic(f).ir ?? [],
        reachable = ir.filter((i) => i.reachable);
      return {
        ...context(f),
        startEvidence: f.provenance,
        startConfidence: f.confidence,
        reachableOperations: reachable.length,
        opaqueOperations: reachable.filter((i) => i.op === "opaque").length,
      };
    },
  );
  tool(
    "get_analysis_provenance",
    "Identify snapshot schema, function evidence, decoder and instruction coverage.",
    at,
    (a, r) => {
      const f = findFunction(r, a.address);
      return {
        ...context(f),
        schema: r.schema,
        decoder: r.info.decoder,
        startEvidence: f.provenance,
        intervalHash: f.sha256,
        instructionBudget: r.info.instructionBudget ?? 32768,
        linearTruncated: r.info.instructionLimitReached,
      };
    },
  );
  tool(
    "get_function_fingerprint",
    "Return the interval SHA-256 and any normalized scalar-CFG digest.",
    at,
    (a, r) => {
      const f = findFunction(r, a.address);
      return {
        algorithm: "sha256",
        digest: f.sha256,
        normalized: f.semantic?.normalizedDigest ?? null,
        start: f.address,
        end: f.end,
        provenance: "GhostCore byte interval and modeled integer operations",
        limitations: [
          "Padding affects the byte digest. The normalized digest describes only the modeled scalar projection.",
        ],
      };
    },
  );
  tool(
    "match_functions",
    "Find exact bytes, matching scalar projections, or same-symbol candidates in another approved project.",
    { ...listing, other: project },
    (a, r) => {
      const first = findFunction(r, a.address),
        right = load(a.other);
      requireSameEngine([{ id: a.project, report: r }, { id: a.other, report: right }]);
      const sameISA = r.info.architecture === right.info.architecture;
      const items = [];
      for (const candidate of right.functions) {
        const equal = sameISA && first.sha256 === candidate.sha256;
        const normalized =
          sameISA &&
          first.semantic?.normalizedDigest &&
          first.semantic.normalizedDigest ===
            candidate.semantic?.normalizedDigest;
        const named =
          !first.name.startsWith("sub_") && first.name === candidate.name;
        if (!equal && !normalized && !named) continue;
        items.push({
          ...small(candidate),
          criterion: equal
            ? "equal bytes"
            : normalized
              ? "equal scalar projection"
              : "equal symbol name",
          rank: equal ? 1 : normalized ? 2 : 3,
          confidence: equal
            ? "exact interval"
            : normalized
              ? "modeled projection"
              : "candidate",
          byteIdentical: equal,
        });
      }
      items.sort((x, y) => x.rank - y.rank);
      return {
        criterion: "ranked independent evidence",
        limitations: [
          "Identical helpers and duplicate symbols can yield several matches. Optimization or register allocation can change the normalized digest.",
        ],
        ...windowOf(items, a),
      };
    },
  );
  tool(
    "get_function_diff",
    "Compare instruction bytes or pseudocode with block and sequence alignment within two explicitly selected functions.",
    {
      ...listing,
      other: project,
      otherAddress: address,
      view: z.enum(["assembly", "pseudocode"]).default("assembly"),
    },
    (a, r) => {
      const right = load(a.other);
      requireSameEngine([{ id: a.project, report: r }, { id: a.other, report: right }]);
      const f = findFunction(r, a.address),
        g = findFunction(right, a.otherAddress);
      return diffIntervals(r, f, right, g, a.offset, a.limit, a.view);
    },
  );
  tool(
    "search_functions",
    "Search original, demangled and locally renamed function names by substring.",
    { project, query: text, ...page },
    (a, r) => {
      const names = new Map(
        db
          .prepare(
            "SELECT address,text FROM notes WHERE project=? AND kind='name'",
          )
          .all(a.project)
          .map((row) => [row.address, row.text]),
      );
      const query = a.query.toLowerCase();
      return windowOf(
        r.functions
          .filter((f) =>
            [f.name, f.demangledName ?? "", names.get(f.address) ?? ""].some(
              (n) => n.toLowerCase().includes(query),
            ),
          )
          .map((f) => ({ ...small(f), name: names.get(f.address) ?? f.name })),
        a,
      );
    },
  );
  tool(
    "get_indirect_branches",
    "Page decoded calls and jumps with an unresolved register or memory target.",
    listing,
    (a, r) => {
      const f = findFunction(r, a.address),
        start = BigInt(f.address),
        end = BigInt(f.end);
      const items = r.instructions
        .filter(
          (i) =>
            i.resolution === "unresolved indirect operand" &&
            BigInt(i.address) >= start &&
            BigInt(i.address) < end,
        )
        .map((i) => ({
          address: i.address,
          flow: i.flow,
          mnemonic: i.mnemonic,
          operands: i.operands,
          resolution: i.resolution,
        }));
      return {
        function: f.address,
        provenance: "GhostCore decoder operand classification",
        confidence: "observed instruction",
        status: r.schema >= 2 ? "decoded" : "legacy",
        limitations: [
          "Targets are unresolved. This inventory covers ordinary indirect transfers and excludes returns and pending object-file relocations.",
        ],
        ...windowOf(items, a),
      };
    },
  );
  tool(
    "get_debug_info",
    "Return selected Mach-O UUID, observed debug sections and attached line count.",
    {
      project,
      view: z.enum(["sections", "functions", "locals"]).default("sections"),
      ...page,
    },
    (a, r) => ({
      uuid: r.info.uuid ?? null,
      sourceIntervals: db
        .prepare("SELECT count(*) AS n FROM source_lines WHERE project=?")
        .get(a.project).n,
      ...(a.view === "sections"
        ? windowOf(
            r.sections.filter(
              (s) => s.segment === "__DWARF" || s.name.startsWith(".debug_"),
            ),
            a,
          )
        : debugRows(
            a.project,
            a.view === "locals" ? "local" : "function",
            null,
            a,
          )),
    }),
  );
  tool(
    "get_source_mapping",
    "Read UUID-matched DWARF source intervals containing a virtual address.",
    listing,
    (a, r) => {
      const va = BigInt(a.address).toString(16).padStart(16, "0");
      const where = " FROM source_lines WHERE project=? AND start<=? AND end>?";
      const total = db
        .prepare("SELECT count(*) AS n" + where)
        .get(a.project, va, va).n;
      const items = db
        .prepare(
          "SELECT start,end,file,line,col" +
            where +
            " ORDER BY start,end,file,line,col LIMIT ? OFFSET ?",
        )
        .all(a.project, va, va, a.limit, a.offset)
        .map((x) => ({
          ...x,
          start: "0x" + BigInt("0x" + x.start).toString(16),
          end: "0x" + BigInt("0x" + x.end).toString(16),
        }));
      return {
        uuid: r.info.uuid ?? null,
        provenance: "UUID-matched DWARF line program",
        confidence: "debug metadata",
        items,
        total,
        next: a.offset + items.length < total ? a.offset + items.length : null,
      };
    },
  );
  if (process.env.GHOST_WRITES === "1") {
    function write(a, va, kind, value) {
      writeApprovedNote(db, a.project, va, kind, value);
      return { address: va, kind, value, provenance: "user declaration" };
    }
    tool(
      "assign_type",
      "Annotate one modeled scalar register or stack slot.",
      { ...at, variable: text, type: z.enum(["uint32_t", "int32_t"]) },
      (a, r) => {
        const f = findFunction(r, a.address);
        if (!types(f).some((t) => t.name === a.variable))
          throw Error("Unknown modeled variable");
        return write(a, f.address, "type:" + a.variable, a.type);
      },
      true,
    );
    tool(
      "set_function_signature",
      "Store a user-authored display declaration for a function.",
      {
        ...at,
        declaration: z
          .string()
          .min(1)
          .max(256)
          .regex(/^[A-Za-z0-9_ (),*]+$/),
      },
      (a, r) =>
        write(
          a,
          findFunction(r, a.address).address,
          "signature",
          a.declaration,
        ),
      true,
    );
  }
}
