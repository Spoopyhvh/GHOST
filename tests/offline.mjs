import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";

const project = resolve(".");
const dir = mkdtempSync(join(tmpdir(), "ghost-offline-"));
try {
  const env = { ...process.env, GHOST_STORE: dir };
  const admin = (...args) =>
    execFileSync("dist/ghost-project", args, { env, encoding: "utf8" }).trim();
  const native = admin("save", "fixtures/branches-arm64");
  admin("offline");
  assert.equal(JSON.parse(admin("privacy")).offline, true);
  assert.equal(JSON.parse(admin("verify", native)).status, "verified");
  for (const args of [[], ["--http"]]) {
    const r = spawnSync("dist/GhostMCP", args, {
      env,
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /private offline setting/);
  }
  const input = readFileSync("fixtures/lua-source.lua");
  const lua = execFileSync("dist/GhostLua", ["-"], {
    input,
    env,
    encoding: "utf8",
  });
  assert.equal(JSON.parse(lua).lua.info.status, "parsed");
  const test = [
    'import { connect } from "node:net";',
    'const pending = connect(47813, "127.0.0.1");',
    'pending.once("connect", () => process.exit(1));',
    'pending.once("error", error => process.exit(error.code === "ERR_ACCESS_DENIED" ? 0 : 2));',
  ].join("\n");
  const probe = spawnSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=" + project,
      "--input-type=module",
      "-e",
      test,
    ],
    { encoding: "utf8", timeout: 3000 },
  );
  assert.equal(probe.status, 0, probe.stderr);
  console.log(
    "Passed offline startup gate, immutable hashes, and permitted static Lua analysis with outbound networking denied",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
