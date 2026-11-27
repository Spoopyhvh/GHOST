import { openSync, fstatSync, readSync, closeSync, constants } from "node:fs";
import { analyzeJavaScript } from "../GhostJavaScript/analyze.mjs";

async function analyze(bytes, kind) {
  if (kind === "javascript") return analyzeJavaScript(bytes);
  const { analyzeWasm } = await import("../GhostWASM/analyze.mjs");
  return analyzeWasm(bytes);
}

try {
  const [kind, path] = process.argv.slice(2);
  if (!["javascript", "wasm"].includes(kind) || !path)
    throw Error("Expected language and input file");
  const fd =
    path === "-"
      ? 0
      : openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const storage = Buffer.alloc(
    (kind === "wasm" ? 4 * 1024 * 1024 : 256 * 1024) + 1,
  );
  let length = 0;
  try {
    if (fd !== 0 && !fstatSync(fd).isFile())
      throw Error("Choose a regular file");
    while (length < storage.length) {
      const count = readSync(
        fd,
        storage,
        length,
        storage.length - length,
        null,
      );
      if (!count) break;
      length += count;
    }
  } finally {
    if (fd !== 0) closeSync(fd);
  }
  if (!length || length === storage.length)
    throw Error("Language input exceeds its analysis budget or is empty");
  const language = await analyze(storage.subarray(0, length), kind);
  const info = {
    format: kind === "wasm" ? "WebAssembly" : "JavaScript source",
    architecture: kind === "wasm" ? "WASM" : "ECMAScript",
    decoder: kind === "wasm" ? "GhostWASM" : "GhostJavaScript",
    entry: null,
    instructionLimitReached: false,
    engineRevision: "5.0.0",
  };
  const summary = {
    schema: 2,
    info,
    language,
    functions: [],
    sections: [],
    instructions: [],
    symbols: [],
    architectures: [],
    segments: [],
    libraries: [],
    strings: [],
    relocations: [],
    xrefs: [],
  };
  const output = JSON.stringify(summary);
  if (Buffer.byteLength(output) > 32 * 1024 * 1024)
    throw Error("Language report exceeds 32 MiB");
  console.log(output);
} catch (error) {
  console.log(JSON.stringify({ error: error.message.slice(0, 400) }));
  process.exitCode = 1;
}
