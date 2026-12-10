import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-blocker-"));
const env = { ...process.env, GHOST_STORE: path.join(root, "analyst's store") };
const client = new Client({ name: "partial-result-regression", version: "1" });
try {
  const source = path.join(root, "leaf.s"),
    object = path.join(root, "leaf.o");
  fs.writeFileSync(
    source,
    `.text
.globl _return_only,_memory_only,_both,_unknown,_word
_return_only:
 rbit w0,w0
 ret
_memory_only:
 str w1,[x0]
 mov w0,#42
 ret
_both:
 rbit w0,w0
 str w0,[x1]
 ret
_unknown:
 blr x8
 ret
_word:
 ldr w8,[x0]
 rev w0,w8
 ret
`,
  );
  execFileSync("clang", ["-arch", "arm64", "-c", source, "-o", object]);
  const admin = (...args) =>
    execFileSync(process.execPath, ["server/admin.mjs", ...args], {
      env,
      encoding: "utf8",
    }).trim();
  const id = admin("approve", object, "auto", "0", "8192");
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["server/ghost.mjs", "--profile", "compact"],
      env,
    }),
  );
  const result = await client.callTool({
    name: "ghost_analyze",
    arguments: {
      project: id,
      targets: ["_return_only", "_memory_only", "_both", "_unknown", "_word"],
    },
  });
  assert(!result.isError, result.content[0].text);
  const rows = JSON.parse(result.content[0].text).functions;
  const lookup = (n) => rows.find((f) => f.name === n);
  const impacts = [
    ["_return_only", "register dependency", "no dependent store observed"],
    [
      "_memory_only",
      "no register dependency observed",
      "store may affect caller memory",
    ],
    ["_both", "register dependency", "store may affect caller memory"],
    ["_unknown", "unknown", "unknown"],
  ];
  for (const [name, ret, mem] of impacts) {
    const b = lookup(name).firstBlocker;
    assert.deepEqual(b.outputImpact, { returnValue: ret, callerMemory: mem });
    const replay = JSON.parse(
      execFileSync("/bin/sh", ["-c", b.replayCommand], { encoding: "utf8" }),
    );
    assert(replay.reproduced);
    assert.equal(replay.current.instruction, b.instruction);
    assert.deepEqual(replay.current.outputImpact, b.outputImpact);
  }
  const word = lookup("_word");
  assert.equal(word.recoveredProjection, "32-bit return");
  const evidence = await client.callTool({
    name: "ghost_evidence",
    arguments: { project: id, refs: ["pseudo:" + word.id.slice(3)] },
  });
  assert(!evidence.isError, evidence.content[0].text);
  assert.match(evidence.content[0].text, /bswap32/);
  assert(!word.firstBlocker);
  admin("revoke", id);
  assert.throws(() => admin("replay-blocker", id, "0x0"), /access revoked/);
  console.log(
    "Compact first-blocker evidence, all four output classifications, one-command reanalysis and grant revocation passed.",
  );
} finally {
  await client.close();
  fs.rmSync(root, { recursive: true, force: true });
}
