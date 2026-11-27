const version = "ghost-annotations/v1";
const maxNotes = 1024;
export const bridgeFileLimit = 512 * 1024;
const address = /^0x[0-9a-f]{1,16}$/;
const allowed = new Set(["bookmark", "comment", "name", "signature"]);

function identity(db, project) {
  const row = db
    .prepare("SELECT source_hash,report FROM projects WHERE id=?")
    .get(project);
  if (!row) throw Error("Unknown local project");
  if (!row.source_hash)
    throw Error("Reimport the original bytes to record a source digest");
  return { sourceSha256: row.source_hash, report: JSON.parse(row.report) };
}

export function exportNotes(db, project) {
  const { sourceSha256, report } = identity(db, project);
  const notes = db
    .prepare(
      "SELECT address,kind,text FROM notes WHERE project=? ORDER BY address,kind LIMIT ?",
    )
    .all(project, maxNotes + 1);
  if (notes.length > maxNotes)
    throw Error("Annotation export exceeds its record ceiling");
  const document = {
    schema: version,
    project,
    sourceSha256,
    architecture: report.info.architecture,
    notes,
  };
  // Allow for the newline emitted by the CLI so redirected output can be imported.
  if (Buffer.byteLength(JSON.stringify(document), "utf8") + 1 > bridgeFileLimit)
    throw Error("Annotation export exceeds the interchange byte budget");
  return document;
}

export function importNotes(db, project, document, apply) {
  if (
    document?.schema !== version ||
    document.project !== project ||
    !Array.isArray(document.notes) ||
    document.notes.length > maxNotes
  )
    throw Error(
      "Expected an annotation interchange document for this snapshot",
    );
  if (apply) db.exec("BEGIN IMMEDIATE");
  try {
    const { sourceSha256, report } = identity(db, project);
    if (
      sourceSha256 !== document.sourceSha256 ||
      report.info.architecture !== document.architecture
    )
      throw Error("Source identity does not match the annotation document");
    const instructions = new Set(
      report.instructions.map((item) => item.address),
    );
    const functions = new Map(
      report.functions.map((item) => [item.address, item]),
    );
    const seen = new Set(),
      pending = [],
      conflicts = [];
    let unchanged = 0;
    const previous = db.prepare(
      "SELECT text FROM notes WHERE project=? AND address=? AND kind=?",
    );
    for (const row of document.notes) {
      if (
        !row ||
        typeof row.address !== "string" ||
        !address.test(row.address) ||
        typeof row.kind !== "string" ||
        typeof row.text !== "string" ||
        !row.text ||
        row.text.length > 256 ||
        !row.text.isWellFormed()
      )
        throw Error("Invalid annotation record");
      const type = row.kind.startsWith("type:");
      const fn = functions.get(row.address);
      if (
        !(allowed.has(row.kind) || type) ||
        (type || row.kind === "name" || row.kind === "signature"
          ? !fn
          : !instructions.has(row.address))
      )
        throw Error("Annotation does not identify the right program location");
      if (row.kind === "signature" && !/^[A-Za-z0-9_ (),*]+$/.test(row.text))
        throw Error("Invalid signature characters");
      if (
        type &&
        (!["uint32_t", "int32_t"].includes(row.text) ||
          !fn.semantic?.ssa?.some(
            (variable) => variable.register === row.kind.slice(5),
          ))
      )
        throw Error("Invalid scalar variable annotation");
      const key = row.address + "/" + row.kind;
      if (seen.has(key)) throw Error("Duplicate annotation location and kind");
      seen.add(key);
      const existing = previous.get(project, row.address, row.kind);
      if (existing?.text === row.text) unchanged++;
      else if (existing)
        conflicts.push({ address: row.address, kind: row.kind });
      else pending.push(row);
    }
    if (apply) {
      if (conflicts.length)
        throw Error("Existing annotations conflict; nothing imported");
      const save = db.prepare(
        "INSERT INTO notes(project,address,kind,text) VALUES(?,?,?,?)",
      );
      for (const row of pending)
        save.run(project, row.address, row.kind, row.text);
      db.exec("COMMIT");
    }
    return {
      schema: version,
      project,
      mode: apply ? "applied" : "preview",
      newNotes: pending.length,
      unchanged,
      conflicts,
    };
  } catch (error) {
    if (apply) db.exec("ROLLBACK");
    throw error;
  }
}
