import { declarations } from "./dwarf.mjs";
// Local import only. Source names are display data and are never opened.
import { execFileSync } from "node:child_process";
import {
  openSync,
  readSync,
  closeSync,
  constants,
  fstatSync,
  statSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join, resolve, basename } from "node:path";
import { tmpdir } from "node:os";
import { db } from "./store.mjs";

export function lineRanges(dump) {
  const rows = [];
  let files = new Map(),
    index = null,
    previous = null;
  for (const line of dump.split("\n")) {
    if (/^debug_line\[/.test(line)) {
      files = new Map();
      index = null;
      previous = null;
      continue;
    }
    const file = /^\s*file_names\[\s*(\d+)\]:/.exec(line);
    if (file) {
      index = Number(file[1]);
      continue;
    }
    const name = /^\s*name:\s*"(.+)"\s*$/.exec(line);
    if (index !== null && name) {
      files.set(index, basename(name[1]).slice(0, 512));
      index = null;
      continue;
    }
    const row = /^(0x[0-9a-f]+)\s+(\d+)\s+(\d+)\s+(\d+)\s+/i.exec(line);
    if (!row) continue;
    const va = BigInt(row[1]);
    if (
      previous &&
      va > BigInt(previous.address) &&
      previous.line > 0 &&
      previous.file
    ) {
      if (rows.length >= 65536) throw Error("Source row limit exceeded");
      rows.push({ ...previous, end: "0x" + va.toString(16) });
    }
    previous = /\bend_sequence\b/.test(line)
      ? null
      : {
          address: "0x" + va.toString(16),
          line: Number(row[2]),
          column: Number(row[3]),
          file: files.get(Number(row[4])),
        };
  }
  return rows;
}
export function attachDebug(id, path) {
  const row = db.prepare("SELECT info FROM projects WHERE id=?").get(id);
  if (!row) throw Error("Unknown project");
  const info = JSON.parse(row.info);
  if (!info.uuid)
    throw Error(
      "Project needs a Mach-O UUID. Re-import the binary with Ghost 2.",
    );
  let input = resolve(path);
  if (statSync(input).isDirectory()) {
    const directory = join(input, "Contents/Resources/DWARF");
    const files = readdirSync(directory, { withFileTypes: true }).filter(
      (x) => x.isFile() && !x.name.startsWith("."),
    );
    if (files.length !== 1)
      throw Error("Select a single DWARF payload file inside the dSYM");
    input = join(directory, files[0].name);
  }
  const fd = openSync(input, constants.O_RDONLY | constants.O_NONBLOCK);
  const temp = mkdtempSync(join(tmpdir(), "ghost-symbols-"));
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size < 32 || st.size > 64 * 1024 * 1024)
      throw Error("Expected a regular DWARF file up to 64 MiB");
    const bytes = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw Error("DWARF file changed");
      offset += n;
    }
    const copy = join(temp, "symbols");
    writeFileSync(copy, bytes, { mode: 0o600 });
    const run = (flag) =>
      execFileSync(
        "/usr/bin/dwarfdump",
        ["--arch=" + info.architecture, flag, copy],
        {
          timeout: 10000,
          maxBuffer: 16 * 1024 * 1024,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    const uuid = /^UUID:\s+([0-9a-f-]{36})\s/im
      .exec(run("--uuid"))?.[1]
      .toLowerCase();
    if (uuid !== info.uuid)
      throw Error("dSYM UUID does not match the project slice");
    const rows = lineRanges(run("--debug-line"));
    if (!rows.length) throw Error("No supported source line intervals");
    const entities = declarations(run("--debug-info"));
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM source_lines WHERE project=?").run(id);
      const add = db.prepare("INSERT INTO source_lines VALUES (?,?,?,?,?,?)");
      for (const r of rows)
        add.run(
          id,
          r.address.slice(2).padStart(16, "0"),
          r.end.slice(2).padStart(16, "0"),
          r.file,
          r.line,
          r.column,
        );
      db.prepare("DELETE FROM debug_entities WHERE project=?").run(id);
      const insert = db.prepare("INSERT INTO debug_entities VALUES (?,?,?,?)");
      for (const e of entities)
        insert.run(id, e.category, e.owner, JSON.stringify(e.data));
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { uuid, rows: rows.length };
  } finally {
    closeSync(fd);
    rmSync(temp, { recursive: true, force: true });
  }
}
