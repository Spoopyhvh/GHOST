import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export function readLocalSpec(path, limit = 16384) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw Error("Choose a regular JSON file");
    const bytes = Buffer.alloc(limit + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    if (!count || count > limit) throw Error("JSON exceeds its byte budget or is empty");
    return JSON.parse(bytes.subarray(0, count));
  } finally {
    closeSync(fd);
  }
}
