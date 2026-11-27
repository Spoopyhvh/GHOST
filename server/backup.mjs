import { backup, DatabaseSync } from "node:sqlite";
import { closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, realpathSync,
         rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";

const suffixes = ["", "-wal", "-shm", "-journal"];

function requireUnusedDestination(path) {
  for (const suffix of suffixes) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false }))
      throw Error("Choose a new filename without an existing file or SQLite sidecar");
  }
}

function syncPath(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// This command needs a read-only source connection before any schema migration.
export async function backupRegistry(args) {
  if (args.length !== 1 || !args[0]) throw Error("Usage: ghost-project backup DESTINATION");
  const registry = process.env.GHOST_STORE || join(homedir(), "Library/Application Support/GHOST");
  const source = realpathSync(join(registry, "projects.sqlite3"));
  const requested = resolve(args[0]), parent = realpathSync(dirname(requested));
  const destination = join(parent, basename(requested));
  if (/-(wal|shm|journal)$/i.test(basename(destination)) || destination === source)
    throw Error("Choose a new snapshot file outside SQLite’s reserved filenames");
  requireUnusedDestination(destination);
  const stage = mkdtempSync(join(parent, ".ghost-backup-"));
  const file = join(stage, "snapshot");
  try {
    closeSync(openSync(file, "wx", 0o600));
    const live = new DatabaseSync(source, { readOnly: true });
    let pages;
    try {
      live.exec("PRAGMA trusted_schema=OFF; BEGIN");
      live.prepare("SELECT id FROM projects LIMIT 1").get();
      pages = await backup(live, file);
    } finally {
      live.close();
    }
    const copy = new DatabaseSync(file);
    try {
      copy.exec("PRAGMA trusted_schema=OFF");
      if (copy.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !== "delete" ||
          copy.prepare("PRAGMA integrity_check(1)").get().integrity_check !== "ok" ||
          copy.prepare("PRAGMA foreign_key_check").get())
        throw Error("Snapshot failed SQLite verification");
    } finally {
      copy.close();
    }
    syncPath(file);
    const bytes = statSync(file).size;
    requireUnusedDestination(destination);
    // Unlike rename(), link() atomically fails when another publisher wins.
    linkSync(file, destination);
    try {
      syncPath(parent);
    } catch (error) {
      throw Error("Snapshot published, but syncing its destination directory failed: " + error.message);
    }
    return { status: "verified", destination, pages, bytes };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
