#!/usr/bin/env python3
"""GHOST 9.1 independent benchmark. Uses only local, owned or system inputs.

Reports medians of repeated runs and peak resident memory (getrusage of the
child). Usage: tests/claude_audit/benchmark.py [--out FILE]
"""
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "dist/GHOST.app/Contents/Resources"
CLI = RES / "GhostCLI"


def timed(args, repeat=5, env=None, stdin=None):
    times, peak, out = [], 0, b""
    for _ in range(repeat):
        t = time.perf_counter()
        # /usr/bin/time -l reports this command tree's own peak resident set.
        r = subprocess.run(["/usr/bin/time", "-l", *args], capture_output=True, env=env, input=stdin, timeout=300)
        times.append(time.perf_counter() - t)
        if r.returncode:
            raise RuntimeError(f"{args[0]} failed: {r.stderr[-300:]!r}")
        out = r.stdout
        for line in r.stderr.decode().splitlines():
            if "maximum resident set size" in line:
                peak = max(peak, int(line.split()[0]))
    return statistics.median(times), peak / 2**20, out


def main():
    out = {"host": subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True).stdout.strip(),
           "macOS": subprocess.run(["sw_vers", "-productVersion"], capture_output=True, text=True).stdout.strip(),
           "results": {}}
    R = out["results"]
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        small = ROOT / "fixtures/branches-arm64"
        t, mem, _ = timed([str(CLI), str(small)], repeat=15)
        R["cliStartupSmallMachO"] = {"medianMs": round(t * 1000, 1), "peakMiB": round(mem, 1)}
        # Larger real inputs: the app's own Swift executable and a system library.
        for label, path in [("ghostAppExecutable", ROOT / "dist/GHOST.app/Contents/MacOS/GHOST"),
                            ("libcapstone", ROOT / "dist/libcapstone.5.dylib")]:
            size = path.stat().st_size
            for budget in ("32768", "65536"):
                t, mem, data = timed([str(CLI), str(path), "auto", "0", budget], repeat=3)
                rep = json.loads(data)
                n_ins = len(rep["instructions"])
                fns = rep["functions"]
                modeled = sum(1 for f in fns if (f.get("semantic") or {}).get("status") == "modeled")
                R[f"{label}-budget{budget}"] = {"bytes": size, "medianS": round(t, 3), "instructions": n_ins,
                    "functions": len(fns), "modeledFunctions": modeled,
                    "instructionsPerSecond": round(n_ins / t), "functionsPerSecond": round(len(fns) / t),
                    "reportMiB": round(len(data) / 2**20, 1), "peakMiB": round(mem, 1)}
        # Lua: a generated ~200 KiB source and a compiled chunk.
        lua = tmp / "big.lua"
        # Stay under the documented 16,384-token source budget.
        lua.write_text("".join(f"local function f{i}(a, b)\n  local t = {{x = a, y = b}}\n  if a > {i} then return t.x + {i} else return t.y * 2 end\nend\n" for i in range(380)))
        t, mem, data = timed([str(CLI), str(lua), "lua"], repeat=3)
        status = json.loads(data)["lua"]["info"]["status"]
        assert status in ("parsed", "partial"), status
        R["luaSource"] = {"bytes": lua.stat().st_size, "functions": 380, "status": status,
                          "medianS": round(t, 3), "peakMiB": round(mem, 1)}
        t, mem, _ = timed([str(CLI), str(ROOT / "fixtures/lua-bytecode/lua-5.4.8.luac"), "lua"], repeat=5)
        R["luaBytecodeSmall"] = {"medianMs": round(t * 1000, 1), "peakMiB": round(mem, 1)}
        # Project save (analysis + SQLite insert) and MCP round trips.
        env = dict(os.environ, GHOST_STORE=str(tmp / "store"), GHOST_REQUESTS_PER_MINUTE="10000")
        t, mem, ident = timed([str(RES / "ghost-project"), "approve", str(ROOT / "dist/GHOST.app/Contents/MacOS/GHOST")], repeat=1, env=env)
        R["projectSaveAppExecutable"] = {"seconds": round(t, 3), "peakMiB": round(mem, 1)}
        t2, _, _ = timed([str(RES / "ghost-project"), "approve", str(ROOT / "dist/GHOST.app/Contents/MacOS/GHOST")], repeat=3, env=env)
        R["projectResaveCached"] = {"medianS": round(t2, 3)}
        script = tmp / "mcp.mjs"
        (tmp / "node_modules").symlink_to(RES / "node_modules")
        script.write_text("""
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
const [res, id] = process.argv.slice(2);
const t0 = performance.now();
const c = new Client({ name: "bench", version: "1" });
await c.connect(new StdioClientTransport({ command: res + "/GhostMCP", env: process.env, stderr: "ignore" }));
const connectMs = performance.now() - t0;
const lat = {};
const call = async (name, args, n = 20) => { const xs = []; let r;
  for (let i = 0; i < n; i++) { const t = performance.now(); r = await c.callTool({ name, arguments: args }); xs.push(performance.now() - t);
    if (r.isError) throw Error(name + JSON.stringify(r.structuredContent)); }
  xs.sort((a, b) => a - b); lat[name] = { p50: +xs[n >> 1].toFixed(1), p95: +xs[Math.floor(n * 0.95)].toFixed(1) }; return r.structuredContent.data; };
const fns = await call("ghost_list_functions", { project: id, limit: 256 });
const a = fns.items.find((f) => f.name && f.name.length) .address;
await call("ghost_get_function", { project: id, address: a });
await call("ghost_decompile", { project: id, address: a });
await call("ghost_get_ssa", { project: id, address: a });
await call("ghost_search_strings", { project: id, query: "GHOST" });
const p = performance.now();
for (let i = 0; i < 100; i++) await c.callTool({ name: "ghost_proof_compare_expressions", arguments: { width: 64, inputs: ["a", "b"], left: ["xor", "a", "b"], right: ["sub", ["or", "a", "b"], ["and", "a", "b"]] } });
const proofsPerSecond = 100000 / (performance.now() - p);
console.log(JSON.stringify({ connectMs: +connectMs.toFixed(1), latencyMs: lat, proofsPerSecond: +proofsPerSecond.toFixed(1) }));
await c.close();
""")
        r = subprocess.run([str(RES / "ghost-node"), str(script), str(RES), ident.decode().strip()], capture_output=True, text=True, env=env, timeout=600)
        if r.returncode:
            raise RuntimeError(r.stderr[-800:])
        R["mcp"] = json.loads(r.stdout.strip().splitlines()[-1])
    text = json.dumps(out, indent=1)
    print(text)
    if len(sys.argv) > 2 and sys.argv[1] == "--out":
        Path(sys.argv[2]).write_text(text + "\n")


if __name__ == "__main__":
    main()
