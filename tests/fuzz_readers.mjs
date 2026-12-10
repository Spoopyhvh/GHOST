// In-process mutation fuzzer for the GHOST language readers.
//
// GhostCLI runs each reader in a helper that reports any exception as a JSON
// error, so a process-level fuzzer cannot tell a deliberate rejection from an
// internal fault. This suite calls the readers directly and fails on:
//   - an exception other than plain Error or the reader's own error class
//     (TypeError, RangeError and similar are reader faults);
//   - a result that cannot be serialized as the helper would serialize it;
//   - an input that takes longer than the per-input deadline, or a hang;
//   - a worker that runs out of heap;
//   - a different result when every fourth input is analyzed a second time,
//     which exposes state that leaks from one input into the next.
// Every file under fixtures/fuzz/<reader>/ is replayed first as a regression.
// Mutation is seeded and deterministic. A finding is minimized and written to
// build/fuzz-findings/.
//
// Usage: node tests/fuzz_readers.mjs [--iterations N] [--seed N] [--only a,b]
//        node tests/fuzz_readers.mjs --replay READER FILE
// The WebAssembly seeds were built with
//   clang --target=wasm32 -O0|-O2 -c fixtures/wasm_lab.c
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const readers = {
  jvm: { module: "Sources/GhostJVM/analyze.mjs", fn: "analyzeJVM", errors: ["JVMClassError"],
    seeds: ["fixtures/jvm/*.class"] },
  jar: { module: "Sources/GhostJVM/jar.mjs", fn: "analyzeJar", errors: ["JVMClassError"],
    seeds: ["fixtures/jvm/*.jar"], share: 0.25 },
  python: { module: "Sources/GhostPython/analyze.mjs", fn: "analyzePython",
    errors: ["PythonBytecodeError"], seeds: ["fixtures/python/*.pyc"] },
  wasm: { module: "Sources/GhostWASM/analyze.mjs", fn: "analyzeWasm", errors: ["UnsupportedWasm"],
    seeds: ["fixtures/wasm/*.wasm"] },
  "lua-bytecode": { module: "Sources/GhostLua/analyze.mjs", fn: "analyzeLua", args: ["lua"],
    seeds: ["fixtures/lua-bytecode/*.luac"], fault: "lua" },
  "lua-source": { module: "Sources/GhostLua/analyze.mjs", fn: "analyzeLua", args: ["lua"],
    seeds: ["fixtures/lua-bytecode/*.lua", "fixtures/holdout/*.lua", "fixtures/lua-source.lua"],
    text: true, fault: "lua", share: 0.5 },
  javascript: { module: "Sources/GhostJavaScript/analyze.mjs", fn: "analyzeJavaScript",
    errors: ["SyntaxError"], seeds: ["fixtures/javascript.js"], text: true, share: 0.5 },
};

function glob(pattern) {
  const dir = join(root, dirname(pattern));
  const [prefix, suffix] = pattern.slice(dirname(pattern).length + 1).split("*");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => suffix === undefined ? name === prefix
    : name.startsWith(prefix) && name.endsWith(suffix)).sort().map((name) => join(dir, name));
}

// ---------------------------------------------------------------------------
// Worker: runs one reader over a deterministic stream of mutated inputs.
// ---------------------------------------------------------------------------
async function work() {
  const { name, iterations, seed, deadlineMs, replay, heartbeat } = workerData;
  const spec = readers[name];
  const beat = new Int32Array(heartbeat);
  const mod = await import(join(root, spec.module));
  const analyze = mod[spec.fn];
  const corpus = spec.seeds.flatMap(glob).map((path) => readFileSync(path));

  let state = (seed ^ 0x9e3779b9) >>> 0 || 1;
  const rnd = (n) => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state % n;
  };
  const bytes = [0, 1, 0x7f, 0x80, 0xff, 0xfe, 0x40, 0x3f, 0x1b];
  const words = [0, 1, 0x7fff, 0x8000, 0xfffe, 0xffff];
  const dwords = [0, 1, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff];
  const tokens = ["(", ")", "{", "}", "[[", "]]", "--[==[", "\"", "'", "`", "\\", "end", "function",
    "local", "goto", "::", "=>", "...", ";", "@", "$", "é", " ", "\0", "0x", "1e9999", "/*", "${"]
    .map((t) => Buffer.from(t));
  const splice = (data, at, len, insert) =>
    Buffer.concat([data.subarray(0, at), insert, data.subarray(at + len)]);

  function mutate(input) {
    let data = Buffer.from(input);
    for (let round = 1 + rnd(6); round > 0 && data.length; round--) {
      const at = rnd(data.length);
      const span = 1 + rnd(Math.min(64, data.length - at));
      switch (rnd(spec.text ? 10 : 8)) {
        case 0: data[at] ^= 1 << rnd(8); break;
        case 1: data[at] = bytes[rnd(bytes.length)]; break;
        case 2: data[at] = rnd(256); break;
        case 3: if (at + 2 <= data.length) data[rnd(2) ? "writeUInt16BE" : "writeUInt16LE"](words[rnd(words.length)], at); break;
        case 4: if (at + 4 <= data.length) data[rnd(2) ? "writeUInt32BE" : "writeUInt32LE"](dwords[rnd(dwords.length)], at); break;
        case 5: data = splice(data, at, span, Buffer.alloc(0)); break;
        case 6: data = splice(data, at, 0, data.subarray(at, at + span)); break;
        case 7: data = data.subarray(0, at); break;
        default: data = splice(data, at, rnd(2) ? 0 : 1, tokens[rnd(tokens.length)]);
      }
    }
    return data;
  }

  function expected(error) {
    if (!(error instanceof Error)) return false;
    if (error.constructor === Error) return true;
    return (spec.errors ?? []).includes(error.name) || (spec.errors ?? []).includes(error.constructor.name);
  }

  const outcomes = { accepted: 0, rejected: 0 };
  const firstDifference = (a, b) => {
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    const near = (text) => text.slice(Math.max(0, i - 60), i + 60);
    return { first: near(a), second: near(b) };
  };
  async function run(input, repeat = false) {
    const start = performance.now();
    let fault = null, observed;
    try {
      observed = JSON.stringify(await analyze(input, ...(spec.args ?? [])));
      outcomes.accepted++;
    } catch (error) {
      observed = "error " + error?.name + ": " + error?.message;
      outcomes.rejected++;
      if (!expected(error)) {
        const frame = String(error?.stack ?? "").split("\n").find((line) => line.includes(root)) ?? "";
        fault = { kind: "fault", error: String(error?.name ?? typeof error),
          message: String(error?.message ?? error).slice(0, 300),
          at: frame.trim().replace(root + "/", "").replace(/^at /, "") };
      }
    }
    const ms = performance.now() - start;
    if (!fault && ms > deadlineMs) fault = { kind: "slow", ms: Math.round(ms) };
    // The previous input left the reader and its dependencies in some state.
    // A second analysis must not depend on it.
    if (!fault && repeat) {
      let again;
      try { again = JSON.stringify(await analyze(input, ...(spec.args ?? []))); }
      catch (error) { again = "error " + error?.name + ": " + error?.message; }
      if (again !== observed) fault = { kind: "nondeterministic", error: "repeat",
        at: firstDifference(observed, again) };
    }
    return fault;
  }

  // Drop chunks while the same fault reproduces at the same location.
  async function minimize(input, fault) {
    const same = (f) => f && f.kind === fault.kind && f.error === fault.error && f.at === fault.at;
    const counted = { ...outcomes };
    let best = input;
    for (let chunk = Math.max(1, best.length >> 1); chunk >= 1; chunk >>= 1) {
      for (let i = 0; i < best.length;) {
        const candidate = Buffer.concat([best.subarray(0, i), best.subarray(i + chunk)]);
        if (candidate.length && same(await run(candidate))) best = candidate;
        else i += chunk;
      }
    }
    Object.assign(outcomes, counted);
    return best;
  }

  const inputs = replay.map((path) => ({ input: readFileSync(path), source: path }));
  const report = (input, source, fault, minimal) => {
    Atomics.store(beat, 1, 1);
    parentPort.postMessage({ type: "finding", source, fault, input: minimal ?? input });
  };
  let executions = 0;
  const seen = new Set();
  for (let i = 0; i < inputs.length + iterations; i++) {
    Atomics.add(beat, 0, 1);
    const { input, source } = i < inputs.length ? inputs[i]
      : { input: mutate(corpus[rnd(corpus.length)]), source: "mutation " + (i - inputs.length) };
    parentPort.postMessage({ type: "current", input, source });
    const fault = await run(input, i % 4 === 0);
    executions++;
    if (!fault) continue;
    // Faults are distinct per throwing location; other kinds once per reader.
    const key = fault.kind + (fault.kind === "fault" ? fault.error + fault.at : "");
    if (seen.has(key) || seen.size >= 8) continue;
    seen.add(key);
    report(input, source, fault, fault.kind === "fault" ? await minimize(input, fault) : input);
  }
  parentPort.postMessage({ type: "done", executions, seeds: corpus.length, replayed: inputs.length, ...outcomes });
}

// ---------------------------------------------------------------------------
// Main thread: one worker per reader, heartbeat watchdog for hangs.
// ---------------------------------------------------------------------------
function fuzz(name, options) {
  const heartbeat = new SharedArrayBuffer(8);
  const beat = new Int32Array(heartbeat);
  const regression = join(root, "fixtures/fuzz", name);
  const replay = options.replay ?? (existsSync(regression)
    ? readdirSync(regression).sort().map((file) => join(regression, file)) : []);
  const iterations = options.replay ? 0 : Math.max(1, Math.round(options.iterations * (readers[name].share ?? 1)));
  return new Promise((done) => {
    const findings = [];
    let current = null, summary = null, last = -1, idle = 0;
    const worker = new Worker(fileURLToPath(import.meta.url), {
      workerData: { name, iterations, seed: options.seed, deadlineMs: options.deadlineMs, replay, heartbeat },
      resourceLimits: { maxOldGenerationSizeMb: 1024, stackSizeMb: 4 },
    });
    const timer = setInterval(() => {
      const now = Atomics.load(beat, 0);
      // Minimization reruns one input many times without a new heartbeat.
      if (now !== last || Atomics.exchange(beat, 1, 0)) { last = now; idle = 0; return; }
      if (++idle * 250 >= options.hangMs) {
        findings.push({ source: current?.source, fault: { kind: "hang", ms: options.hangMs }, input: current?.input });
        clearInterval(timer);
        worker.terminate();
      }
    }, 250);
    worker.on("message", (message) => {
      if (message.type === "current") current = message;
      else if (message.type === "finding") findings.push(message);
      else if (message.type === "done") summary = message;
    });
    worker.on("error", (error) => {
      findings.push({ source: current?.source, fault: { kind: "crash", error: String(error).slice(0, 300) },
        input: current?.input });
    });
    worker.on("exit", () => {
      clearInterval(timer);
      done({ name, iterations, summary, findings });
    });
  });
}

function flag(args, name, fallback) {
  const at = args.indexOf(name);
  return at < 0 ? fallback : args[at + 1];
}

if (!isMainThread) {
  await work();
} else {
  const args = process.argv.slice(2);
  const replayAt = args.indexOf("--replay");
  const options = {
    iterations: Number(flag(args, "--iterations", process.env.GHOST_FUZZ_ITERATIONS ?? 20000)),
    seed: Number(flag(args, "--seed", process.env.GHOST_FUZZ_SEED ?? 0x6f57)),
    deadlineMs: Number(process.env.GHOST_FUZZ_DEADLINE_MS ?? 3000),
    hangMs: Number(process.env.GHOST_FUZZ_HANG_MS ?? 10000),
  };
  assert(Number.isSafeInteger(options.iterations) && options.iterations >= 0, "invalid --iterations");
  assert(Number.isSafeInteger(options.seed), "invalid --seed");
  let names;
  if (replayAt >= 0) {
    const [name, file] = args.slice(replayAt + 1);
    assert(readers[name], "Unknown reader: " + name);
    names = [name];
    options.replay = [resolve(file)];
  } else {
    names = (flag(args, "--only", null)?.split(",") ?? Object.keys(readers));
    for (const name of names) assert(readers[name], "Unknown reader: " + name);
  }
  const started = performance.now();
  const results = await Promise.all(names.map((name) => fuzz(name, options)));
  const out = join(root, "build/fuzz-findings");
  let failed = 0;
  for (const { name, iterations, summary, findings } of results) {
    if (!options.replay) assert(summary?.seeds > 0 || findings.length, `${name} has no seed inputs`);
    for (const finding of findings) {
      failed++;
      let file = "(input unavailable)";
      if (finding.input) {
        const input = Buffer.from(finding.input);
        mkdirSync(out, { recursive: true });
        file = join(out, `${name}-${finding.fault.kind}-${createHash("sha256").update(input).digest("hex").slice(0, 16)}.bin`);
        writeFileSync(file, input);
      }
      console.error(`FINDING ${name} ${JSON.stringify(finding.fault)} from ${finding.source}\n  reproducer: ${file}` +
        `\n  replay: node tests/fuzz_readers.mjs --replay ${name} ${file}`);
    }
    if (summary) console.log(JSON.stringify({ reader: name, executions: summary.executions,
      replayed: summary.replayed, mutations: iterations, seeds: summary.seeds,
      accepted: summary.accepted, rejected: summary.rejected, findings: findings.length }));
  }
  console.log(JSON.stringify({ suite: "GHOST reader fuzz", seed: options.seed, readers: names.length,
    seconds: +((performance.now() - started) / 1000).toFixed(1), findings: failed }));
  if (failed) process.exitCode = 1;
}
