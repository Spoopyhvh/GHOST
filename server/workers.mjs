// A small pool keeps protocol I/O responsive while indexing snapshot JSON.
import { Worker } from "node:worker_threads";
const poolSize = 4;
const slots = Array.from({ length: poolSize }, () => ({}));
// GhostProof frees each Z3 context when its proof settles (9.1 audit CA-02,
// CA-08), so solver memory no longer accumulates in a worker. Retiring a
// worker after many solver requests remains as defense in depth against
// growth inside the WASM runtime itself.
const solverTools = new Set(["proof_compare_expressions", "sym_explore_decision_tree",
  "proof_compare_memory_effects", "proof_compare_functions"]);
export const solverRequestsPerWorker = 1024;
// 9.2: requests wait in a bounded queue instead of failing when all workers
// are busy. Solver-capable requests are additionally capped so that at most
// two Z3 instances run at once (each worker owns its own WASM heap).
export const maxQueued = 64;
export const maxConcurrentSolver = 2;
const queueWaitMs = 20000;
const timeouts = { batch: 20000, compare: 15000, evidence: 15000 };
const mayUseSolver = (name, args) => solverTools.has(name) ||
  (name === "compare" && args?.formal === true) ||
  (name === "evidence" && args?.refs?.some?.((r) => String(r).startsWith("proof:"))) ||
  (name === "batch" && args?.ops?.some?.((op) => op?.tool === "compare" && op?.args?.formal === true));
const queue = [];
let solverActive = 0;
export const poolStats = { peakBusy: 0, peakQueued: 0, queuedTotal: 0, rejectedBusy: 0, timeouts: 0, cancelled: 0 };
export const busyWorkers = () => slots.filter((s) => s.busy).length;
export const queuedRequests = () => queue.length;

function pump() {
  for (let i = 0; i < queue.length; i++) {
    const job = queue[i];
    const slot = slots.find((s) => !s.busy);
    if (!slot) return;
    if (job.solver && solverActive >= maxConcurrentSolver) continue;
    queue.splice(i--, 1);
    clearTimeout(job.waitTimer);
    job.signal?.removeEventListener("abort", job.onAbort);
    run(slot, job);
  }
}

// Start workers before the first request so a new client session does not
// pay module loading on its first tool call. Idle workers hold no project data.
export function prewarm(count = 1) {
  for (const slot of slots.slice(0, count)) {
    if (slot.worker || slot.busy) continue;
    slot.solverRequests = 0;
    slot.worker = new Worker(new URL("./ghost.mjs", import.meta.url));
    slot.worker.unref();
    slot.worker.once("error", () => { if (!slot.busy) slot.worker = null; });
  }
}

export function execute(name, args, signal, info = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const job = { name, args, signal, info, resolve, reject, solver: mayUseSolver(name, args) };
    const free = slots.find((s) => !s.busy);
    if (free && !(job.solver && solverActive >= maxConcurrentSolver)) return run(free, job);
    if (queue.length >= maxQueued) {
      poolStats.rejectedBusy++;
      return reject(Error("Analysis queue full; retry after pending requests complete"));
    }
    job.onAbort = () => {
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
      clearTimeout(job.waitTimer);
      poolStats.cancelled++;
      reject(Error("Request cancelled"));
    };
    job.waitTimer = setTimeout(() => {
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
      signal?.removeEventListener("abort", job.onAbort);
      poolStats.timeouts++;
      reject(Error("Analysis request waited too long for a worker"));
    }, queueWaitMs);
    signal?.addEventListener("abort", job.onAbort, { once: true });
    queue.push(job);
    poolStats.queuedTotal++;
    poolStats.peakQueued = Math.max(poolStats.peakQueued, queue.length);
    info.queued = queue.length;
  });
}

function run(slot, { name, args, signal, info, resolve, reject, solver }) {
  slot.busy = true;
  if (solver) solverActive++;
  info.workersBusy = busyWorkers();
  poolStats.peakBusy = Math.max(poolStats.peakBusy, info.workersBusy);
  if (!slot.worker) slot.solverRequests = 0;
  const worker = (slot.worker ??= new Worker(
    new URL("./ghost.mjs", import.meta.url),
  ));
  const retire = solver && ++slot.solverRequests >= solverRequestsPerWorker;
  worker.unref();
  function finish(error, data, discard = false) {
    if (!slot.busy || slot.worker !== worker) return;
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    worker.off("message", receive);
    worker.off("error", failed);
    worker.off("exit", exit);
    slot.busy = false;
    if (solver) solverActive--;
    if (discard) {
      slot.worker = null;
      void worker.terminate();
    }
    if (error) reject(error);
    else resolve(data);
    queueMicrotask(pump);
  }
  function cancel() {
    poolStats.cancelled++;
    finish(Error("Request cancelled"), null, true);
  }
  function failed(e) {
    finish(e, null, true);
  }
  function exit() {
    failed(Error("Worker exited"));
  }
  function receive({ data, error, meta }) {
    if (meta) Object.assign(info, meta);
    finish(error ? Error(error) : null, data, retire);
  }
  const timer = setTimeout(() => {
    poolStats.timeouts++;
    finish(Error("Analysis request timed out"), null, true);
  }, timeouts[name] ?? 10000);
  worker.once("error", failed);
  worker.once("exit", exit);
  worker.once("message", receive);
  signal?.addEventListener("abort", cancel, { once: true });
  worker.postMessage({ name, args });
}
