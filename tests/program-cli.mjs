import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const store = mkdtempSync(join(tmpdir(), "ghost-script-test-"));
const admin = (...args) =>
  execFileSync("dist/ghost-project", args, {
    env: { ...process.env, GHOST_STORE: store },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

try {
  const project = admin("save", "fixtures/branches-arm64");
  const program = "sdk/examples/instruction-counts.json";
  assert.throws(() => admin("script-run", project, program));
  assert.equal(
    JSON.parse(
      admin("report-extension", project, "sdk/examples/functions.json"),
    ).apiVersion,
    1,
  );
  admin("grant", project);
  const result = JSON.parse(admin("script-run", project, program));
  assert.equal(result.apiVersion, 2);
  assert(result.rows.some((row) => row.value === "bl" && row.count >= 2));
  assert.equal(result.stages.length, 3);
  admin("revoke", project);
  assert.throws(() => admin("script-run", project, program));
  assert.equal(
    JSON.parse(
      admin("report-extension", project, "sdk/examples/functions.json"),
    ).apiVersion,
    1,
  );
  console.log(
    "PASS GhostScript local CLI, private and revoked projects, and v1 report compatibility",
  );
} finally {
  rmSync(store, { recursive: true, force: true });
}
