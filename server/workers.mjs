// A small pool keeps protocol I/O responsive while indexing snapshot JSON.
import { Worker } from "node:worker_threads";
const slots = Array.from({ length: 4 }, () => ({}));
// Each Z3 proof allocates a solver context of roughly 8 MiB in the WASM heap,
// which JavaScript finalizers rarely reclaim. Sharing one context is unsafe
// because finalizers can release terms while a check runs. A worker therefore
// retires after a bounded number of solver requests, well below the 2 GiB
// heap limit that previously aborted and stalled requests (9.1 audit CA-02).
const solverTools = new Set(["proof_compare_expressions", "sym_explore_decision_tree",
  "proof_compare_memory_effects", "proof_compare_functions"]);
export const solverRequestsPerWorker = 32;
export function execute(name, args, signal) {
  signal?.throwIfAborted();
  const slot = slots.find((s) => !s.busy);
  if (!slot)
    throw Error("Analysis workers busy; retry after pending requests complete");
  slot.busy = true;
  if (!slot.worker) slot.solverRequests = 0;
  const worker = (slot.worker ??= new Worker(
    new URL("./ghost.mjs", import.meta.url),
  ));
  const retire = solverTools.has(name) &&
    ++slot.solverRequests >= solverRequestsPerWorker;
  worker.unref();
  return new Promise((resolve, reject) => {
    function finish(error, data, discard = false) {
      if (!slot.busy || slot.worker !== worker) return;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      worker.off("message", receive);
      worker.off("error", failed);
      worker.off("exit", exit);
      slot.busy = false;
      if (discard) {
        slot.worker = null;
        void worker.terminate();
      }
      if (error) reject(error);
      else resolve(data);
    }
    function cancel() {
      finish(Error("Request cancelled"), null, true);
    }
    function failed(e) {
      finish(e, null, true);
    }
    function exit() {
      failed(Error("Worker exited"));
    }
    function receive({ data, error }) {
      finish(error ? Error(error) : null, data, retire);
    }
    const timer = setTimeout(
      () => finish(Error("Analysis request timed out"), null, true),
      10000,
    );
    worker.once("error", failed);
    worker.once("exit", exit);
    worker.once("message", receive);
    signal?.addEventListener("abort", cancel, { once: true });
    worker.postMessage({ name, args });
  });
}
