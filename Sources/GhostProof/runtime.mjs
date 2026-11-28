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
  // z3-solver releases contexts and terms from JavaScript finalizers. Those
  // run on this thread whenever it is idle, including while a check runs on a
  // Z3 thread, and corrupted the shared WASM heap ("corrupted its heap memory
  // area"), aborting the whole GhostMCP process (9.1 audit CA-08). They also
  // reclaimed memory too late to prevent heap exhaustion (CA-02). The API is
  // created with an inert registry; every proof frees its context explicitly.
  const Registry = globalThis.FinalizationRegistry;
  globalThis.FinalizationRegistry = class {
    register() {}
    unregister() {}
  };
  try {
    return { api: createApi(Z3), Z3 };
  } finally {
    globalThis.FinalizationRegistry = Registry;
  }
}

// Proofs run one at a time per thread. No Z3 call on this thread can overlap
// a check on a solver thread, and each context (with all of its terms) is
// deleted as soon as its proof settles.
let queue = Promise.resolve();
export function withProofContext(name, work) {
  const run = queue.then(async () => {
    kernel ??= initialize();
    const { api, Z3 } = await kernel;
    const context = new api.Context(name);
    try {
      return await work(context);
    } finally {
      Z3.del_context(context.ptr);
    }
  });
  queue = run.catch(() => {});
  return run;
}
