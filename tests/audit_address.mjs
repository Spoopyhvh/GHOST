import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = resolve(process.env.GHOST_TEST_ROOT ?? ".");
const folder = mkdtempSync(join(tmpdir(), "ghost-address-"));
const env = { ...process.env, GHOST_STORE: join(folder, "registry") };
const client = new Client({ name: "address-audit", version: "1" });
try {
  const native = join(folder, "audit.o");
  execFileSync("clang", ["-target", "aarch64-linux-gnu", "-O1", "-c", "fixtures/audit_native.c", "-o", native]);
  const raw = join(folder, "arithmetic");
  writeFileSync(raw, Buffer.from("c0035fd6", "hex"));
  const approve = (...args) => execFileSync(join(root, "dist/ghost-project"), ["approve", ...args], { env, encoding: "utf8" }).trim();
  const object = approve(native);
  const unique = approve(raw, "arm64");
  await client.connect(new StdioClientTransport({ command: join(root, "dist/GhostMCP"), env }));
  for (const [tool, extra] of [["read_bytes", { length: 4 }], ["resolve_address", {}]]) {
    const call = (project) => client.callTool({ name: "ghost_" + tool, arguments: { project, address: "0x0", ...extra } });
    const unambiguous = await call(unique);
    assert(!unambiguous.isError);
    if (tool === "read_bytes") assert.equal(unambiguous.structuredContent.data.bytes, "c0035fd6");
    else assert.equal(unambiguous.structuredContent.data.fileOffset, "0x0");
    const ambiguous = await call(object);
    assert.match(ambiguous.structuredContent.error ?? "silently selected a section", /ambiguous/i);
    assert(ambiguous.isError);
  }
  console.log("PASS two production MCP address operations on overlapping ELF and unambiguous raw intervals");
} finally {
  await client.close();
  rmSync(folder, { recursive: true, force: true });
}
