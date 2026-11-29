import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";
const root = process.env.GHOST_LUA_COMPILERS,
  repo = path.join(root, "json.lua");
const revision = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
assert.equal(revision, "dbf4b2dd2eb7c23be2773c89eb059dadd6436f94");
const source = execFileSync("git", ["-C", repo, "show", "HEAD:json.lua"]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eclipse-json-"));
try {
  const file = path.join(dir, "json.lua"),
    out = path.join(dir, "chunk");
  fs.writeFileSync(file, source);
  const results = [];
  for (const dialect of [
    "lua-5.1.5",
    "lua-5.2.4",
    "lua-5.3.6",
    "lua-5.4.8",
    "LuaJIT-2.0",
    "LuaJIT-2.1",
  ]) {
    const bin = path.resolve(root, dialect, "src"),
      jit = dialect.startsWith("LuaJIT");
    execFileSync(
      path.join(bin, jit ? "luajit" : "luac"),
      jit ? ["-bg", file, out] : ["-o", out, file],
      {
        env: {
          PATH: "/usr/bin:/bin",
          LANG: "C",
          LUA_PATH: path.join(bin, "?.lua"),
        },
        timeout: 5000,
      },
    );
    const bytes = fs.readFileSync(out),
      start = performance.now(),
      report = analyzeBytecode(bytes);
    const recovered = report.functions.filter(
      (f) => f.reconstruction.status === "reconstructed",
    );
    results.push({
      dialect,
      prototypes: report.functions.length,
      emitted: recovered.length,
      ms: +(performance.now() - start).toFixed(2),
      bytes: bytes.length,
      diagnostics: report.diagnostics.length,
      recovered: recovered.map((f) => [
        f.id,
        f.range.startLine,
        f.range.endLine,
      ]),
    });
  }
  console.log(JSON.stringify({ revision, results }, null, 2));
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
