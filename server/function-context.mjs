import { maxNativeInputBytes } from "./input-limits.mjs";
import { createHash } from "node:crypto";
import { getEvidence } from "./evidence.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const maxPage = 16;
const sectionNames = [
  "instructions",
  "pseudocode",
  "edges",
  "evidence",
  "diagnostics",
  "limitations",
];

export function functionContextSchema(z) {
  const address = z.string().regex(/^0x[0-9a-f]{1,16}$/i);
  const hash = z.string().regex(/^[0-9a-f]{64}$/);
  const displayText = z.string();
  const page = (shape) =>
    z.strictObject({
      items: z.array(shape).max(maxPage),
      total: z.int().nonnegative(),
      next: z.int().nonnegative().nullable(),
    });
  return z.strictObject({
    snapshot: z.strictObject({
      sourceSha256: hash,
      recordedSourceSha256: hash.nullable(),
      reportRevision: z.int().nonnegative(),
      engineRevision: z.string().nullable(),
      architecture: z.string(),
      decoder: z.string().nullable(),
    }),
    function: z.strictObject({
      address,
      end: address,
      name: displayText,
      confidence: z.string(),
      startEvidence: z.string(),
      intervalSha256: hash,
      recordedIntervalSha256: hash.nullable(),
    }),
    decompilation: z.strictObject({
      status: z.string(),
      style: z.string(),
      basis: z.string(),
    }),
    assumptions: z.array(z.string()),
    instructions: page(
      z.strictObject({
        address,
        offset: address,
        bytes: z.string(),
        mnemonic: z.string(),
        operands: z.string(),
        flow: z.string(),
        target: address.nullable(),
      }),
    ),
    edges: page(
      z.strictObject({ from: address, to: address, kind: z.string() }),
    ),
    pseudocode: page(
      z.strictObject({ address, ir: z.string(), text: displayText }),
    ),
    evidence: page(
      z.strictObject({
        id: z.string().uuid(),
        anchor: address,
        revision: z.int().positive(),
        capturedAt: z.string(),
        note: displayText,
        author: z.string(),
        noteClassification: z.literal("unverified annotation"),
      }),
    ),
    diagnostics: page(z.strictObject({ address, reason: displayText })),
    limitations: page(z.string()),
  });
}

function buildContext(db, args, load, findFunction, sectionAt, windowOf) {
  // One SQLite read snapshot covers the bytes, report cache validation, and
  // current sharing decisions. The dispatcher separately guards delivery.
  const row = db
    .prepare(
      "SELECT source,source_hash,report_revision FROM projects WHERE id=? AND approved=1" +
        " AND length(source) BETWEEN 1 AND ?",
    )
    .get(args.project, maxNativeInputBytes);
  if (!row) throw Error("Project unavailable or access revoked");
  if (
    args.reportRevision !== undefined &&
    args.reportRevision !== row.report_revision
  )
    throw Error("Report revision changed. Restart from the first page.");
  const report = load(args.project);
  const f = findFunction(report, args.address);
  const start = BigInt(f.address),
    end = BigInt(f.end);
  if (end <= start || end - start > BigInt(row.source.byteLength))
    throw Error("Function interval exceeds the saved input");
  if (
    report.functions.filter((candidate) => candidate.address === f.address)
      .length !== 1
  )
    throw Error("Ambiguous function start");
  sectionAt(report.sections, start, end - start);
  const instructions = report.instructions.filter((i) => {
    const address = BigInt(i.address);
    return address >= start && address < end;
  });
  const addresses = new Map(instructions.map((i) => [i.address, i]));
  const first = addresses.get(f.address);
  if (!first || addresses.size !== instructions.length)
    throw Error("Missing or ambiguous decoded instruction locations");

  const bytes = Buffer.from(
    row.source.buffer,
    row.source.byteOffset,
    row.source.byteLength,
  );
  const sourceSha256 = digest(bytes);
  if (row.source_hash && row.source_hash !== sourceSha256)
    throw Error("Snapshot bytes disagree with the recorded digest");
  const fileStart = Number(BigInt(first.offset)),
    length = Number(end - start);
  if (
    !Number.isSafeInteger(fileStart) ||
    fileStart < 0 ||
    fileStart > bytes.length - length
  )
    throw Error("Function has no bounded contiguous file interval");
  const intervalSha256 = digest(bytes.subarray(fileStart, fileStart + length));
  if (f.sha256 && f.sha256 !== intervalSha256)
    throw Error("Function bytes disagree with the saved report");

  function checkedInstruction(i) {
    const expected = fileStart + Number(BigInt(i.address) - start);
    if (
      BigInt(i.offset) !== BigInt(expected) ||
      !Number.isSafeInteger(i.size) ||
      i.size < 1 ||
      i.size > 16 ||
      expected + i.size > fileStart + length ||
      bytes.toString("hex", expected, expected + i.size) !== i.bytes
    )
      throw Error("Decoded instruction disagrees with the stored source bytes");
    return {
      address: i.address,
      offset: i.offset,
      bytes: i.bytes,
      mnemonic: i.mnemonic,
      operands: i.operands,
      flow: i.flow,
      target: i.target ?? null,
    };
  }
  function page(name, rows, project) {
    const result = windowOf(rows, {
      offset: args.offsets?.[name] ?? 0,
      limit: args.limit,
    });
    if (project) result.items = result.items.map(project);
    return result;
  }

  const references = db
    .prepare(
      "SELECT id,anchor FROM evidence_records WHERE project=? AND shared=1" +
        " AND source_sha256=? AND report_revision=? ORDER BY length(anchor),anchor,id",
    )
    .all(args.project, sourceSha256, row.report_revision)
    .filter((e) => addresses.has(e.anchor));
  const evidence = page("evidence", references, ({ id, anchor }) => {
    const record = getEvidence(db, args.project, id, true);
    const instruction = checkedInstruction(addresses.get(anchor));
    if (
      record.observation.operation?.bytes !== instruction.bytes ||
      record.observation.operation?.fileOffset !== instruction.offset
    )
      throw Error(
        "Shared evidence disagrees with the current decoded location",
      );
    return {
      id,
      anchor,
      revision: record.revision,
      capturedAt: record.capturedAt,
      note: record.note,
      author: record.author,
      noteClassification: "unverified annotation",
    };
  });
  const semantic = f.semantic;
  const modeled = semantic?.status === "modeled";
  return {
    snapshot: {
      sourceSha256,
      recordedSourceSha256: row.source_hash,
      reportRevision: row.report_revision,
      engineRevision: report.info.engineRevision ?? null,
      architecture: report.info.architecture,
      decoder: report.info.decoder ?? null,
    },
    function: {
      address: f.address,
      end: f.end,
      name: f.name,
      confidence: f.confidence,
      startEvidence: f.provenance,
      intervalSha256,
      recordedIntervalSha256: f.sha256 ?? null,
    },
    decompilation: {
      status: semantic?.status ?? "legacy",
      style: modeled ? semantic.style : "block-local",
      basis: modeled
        ? "Saved whole-function model"
        : "Saved instruction-local fallback",
    },
    assumptions: [
      "Function boundaries follow the saved analysis. CFG edges are recovered edges.",
      "Pseudocode inherits the model's limitations. Examine diagnostics and unresolved statements.",
      "Evidence includes only independently shared records captured at this report revision and matching its instruction bytes.",
      "Report revision pins the saved analysis. Evidence pages reflect current sharing at each call.",
      "Evidence notes and author labels are untrusted operator input.",
    ],
    instructions: page("instructions", instructions, checkedInstruction),
    pseudocode: page("pseudocode", modeled ? semantic.lines : f.pseudocode),
    edges: page("edges", f.cfg.edges),
    evidence,
    diagnostics: page("diagnostics", semantic?.diagnostics ?? []),
    limitations: page(
      "limitations",
      semantic?.limitations ?? [
        "Legacy report has no whole-function semantic contract.",
      ],
    ),
  };
}

export function registerFunctionContext(
  tool,
  { db, project, address, z, load, findFunction, sectionAt, windowOf },
) {
  const offset = z.int().min(0).max(1_000_000).optional();
  tool(
    "get_function_context",
    "Read a native function's byte-checked instructions, paged pseudocode, recovered CFG edges, diagnostics and independently shared evidence.",
    {
      project,
      address,
      limit: z.int().min(1).max(maxPage).default(8),
      offsets: z
        .strictObject(Object.fromEntries(sectionNames.map((n) => [n, offset])))
        .optional(),
      reportRevision: z.int().nonnegative().optional(),
    },
    (args) => {
      db.exec("BEGIN");
      try {
        const result = buildContext(
          db,
          args,
          load,
          findFunction,
          sectionAt,
          windowOf,
        );
        db.exec("COMMIT");
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
  );
}
