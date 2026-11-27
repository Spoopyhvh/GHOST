import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const store = mkdtempSync(join(tmpdir(), "ghost-mcp-budget-"));
const child = spawn(process.env.GHOST_TEST_MCP ?? "dist/GhostMCP", [], {
  env: { ...process.env, GHOST_STORE: store },
  stdio: ["pipe", "pipe", "pipe"],
});
try {
  let output = "", diagnostics = "";
  child.stdin.on("error", () => {});
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { diagnostics += chunk; });
  const timeout = setTimeout(() => child.kill(), 5000);
  try {
    const closed = once(child, "close");
    child.stdin.write(Buffer.alloc(80 * 1024, 32));
    const [code, signal] = await closed;
    assert.equal(signal, null, "Oversized input must close stdio promptly");
    assert.equal(code, 0);
    assert.equal(output, "");
    assert.match(diagnostics, /input buffer exceeded the request byte limit/);
  } finally {
    clearTimeout(timeout);
  }
  console.log("PASS 64 KiB stdio request bound closes oversized input without running analysis");
} finally {
  rmSync(store, { recursive: true, force: true });
}
