import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let kernel;

async function initialize() {
  // The pinned Z3 Node entry combines these same layers. Set Emscripten's
  // guest argv[0] explicitly: its WASI environment writer accepts one-byte
  // characters, whereas the actual macOS installation path can be Unicode.
  const createModule = require("z3-solver/build/z3-built.js");
  const { init } = require("z3-solver/build/low-level");
  const { createApi } = require("z3-solver/build/high-level");
  const { Z3 } = await init(() => createModule({ thisProgram: "GhostProof" }));
  return createApi(Z3);
}

export async function proofContext(name) {
  kernel ??= initialize();
  const { Context } = await kernel;
  return new Context(name);
}
