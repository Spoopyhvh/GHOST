import { openSync, fstatSync, readSync, closeSync, constants } from "node:fs";
import { analyzeJavaScript } from "../GhostJavaScript/analyze.mjs";

async function analyze(bytes, kind) {
  if (kind === "jar") return (await import("../GhostJVM/jar.mjs")).analyzeJar(bytes);
  if (kind === "javascript") return analyzeJavaScript(bytes);
  if (kind === "python")
    return (await import("../GhostPython/analyze.mjs")).analyzePython(bytes);
  if (kind === "jvm")
    return (await import("../GhostJVM/analyze.mjs")).analyzeJVM(bytes);
  const { analyzeWasm } = await import("../GhostWASM/analyze.mjs");
  return analyzeWasm(bytes);
}

try {
  const [kind, path] = process.argv.slice(2);
  if (!["javascript", "wasm", "python", "jvm", "jar"].includes(kind) || !path)
    throw Error("Expected language and input file");
  const fd =
    path === "-"
      ? 0
      : openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const storage = Buffer.alloc(
    (kind === "jar" ? 32 * 1024 * 1024 : kind === "javascript" ? 256 * 1024 : 4 * 1024 * 1024) + 1,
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
  const [format, architecture, decoder] = {
    wasm: ["WebAssembly", "WASM", "GhostWASM"],
    javascript: ["JavaScript source", "ECMAScript", "GhostJavaScript"],
    python: ["CPython bytecode", "CPython", "GhostPython"],
    jar: ["Java archive", "JVM", "GhostJAR"],
    jvm: ["JVM class", "JVM", "GhostJVM"],
  }[kind];
  const info = {
    format,
    architecture,
    decoder,
    entry: null,
    instructionLimitReached: false,
    engineRevision: "9.0.0",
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
