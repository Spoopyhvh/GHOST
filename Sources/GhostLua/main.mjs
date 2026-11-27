import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { analyzeLua } from "./analyze.mjs";

try {
  const [file, mode = "lua"] = process.argv.slice(2);
  if (!file || !["lua", "luau", "5.1", "5.2", "5.3", "5.4", "LuaJIT"].includes(mode))
    throw Error("Usage: GhostLua FILE|- [lua|luau|5.1|5.2|5.3|5.4|LuaJIT]");
  const fd = file === "-" ? 0 : openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (fd !== 0 && !fstatSync(fd).isFile()) throw Error("Choose a regular file");
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const json = JSON.stringify(analyzeLua(bytes.subarray(0, length), mode));
    if (Buffer.byteLength(json) > 32 * 1024 * 1024) throw Error("Lua report exceeds 32 MiB");
    console.log(json);
  } finally {
    if (fd !== 0) closeSync(fd);
  }
} catch (error) {
  console.log(JSON.stringify({ error: error.message.slice(0, 400) }));
  process.exitCode = 1;
}
