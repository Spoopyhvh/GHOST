import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { jniNavigation } from "../server/jni.mjs";
import { analyzeJVM } from "../Sources/GhostJVM/analyze.mjs";
import { diffIntervals } from "../server/diff.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ghost-nav-")),
  env = { ...process.env, GHOST_STORE: tmp };
const client = new Client({ name: "navigation-test", version: "1" });
const run = (cmd, args) =>
  execFileSync(cmd, args, {
    encoding: "utf8",
    env,
    maxBuffer: 32 * 1024 * 1024,
  });
const approve = (file, mode) =>
  run(process.execPath, ["server/admin.mjs", "approve", file, mode]).trim();
function build(version) {
  const file = path.join(tmp, "version" + version),
    asm = file + ".s";
  fs.writeFileSync(
    asm,
    `.text
.globl _threshold
_threshold:
 stp x29,x30,[sp,#-16]!
 ${version === 2 ? "bl _log" : ""}
 cmp x0,#${version === 2 ? 9 : 7}
 cset w0,lt
 ldp x29,x30,[sp],#16
 ret
.globl _log
_log:
 ret
.globl _writer
_writer:
 str x1,[x0,#8]
 ret
.globl _first
_first:
 stp x29,x30,[sp,#-16]!
 bl _writer
 ldp x29,x30,[sp],#16
 ret
.globl _second
_second:
 stp x29,x30,[sp,#-16]!
 mov x0,x2
 mov x1,x3
 bl _writer
 ldp x29,x30,[sp],#16
 ret
.globl _outer
_outer:
 stp x29,x30,[sp,#-16]!
 mov x2,x4
 mov x3,#42
 bl _second
 ldp x29,x30,[sp],#16
 ret
.globl _choice
_choice:
 stp x29,x30,[sp,#-16]!
 cmp x1,#0
 csel x0,x0,x2,eq
 bl _writer
 ldp x29,x30,[sp],#16
 ret
.globl _Java_NativeBridge_read__I
_Java_NativeBridge_read__I:
 ret
.globl _Java_NativeBridge_read__J
_Java_NativeBridge_read__J:
 ret
`,
  );
  run("clang", ["-arch", "arm64", "-dynamiclib", asm, "-o", file]);
  return {
    id: approve(file, "auto"),
    report: JSON.parse(run("dist/GhostCLI", [file])),
  };
}
try {
  const first = build(1),
    second = build(2),
    java = approve("fixtures/jvm/NativeBridge.class", "jvm");
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["server/ghost.mjs", "--profile", "compact"],
      env,
    }),
  );
  async function call(tool, args) {
    const res = await client.callTool({
      name: "ghost_" + tool,
      arguments: args,
    });
    assert(!res.isError, res.content[0].text);
    return JSON.parse(res.content[0].text);
  }
  const fn = (r, name) => r.report.functions.find((f) => f.name === name);
  const f = fn(first, "_threshold"),
    g = fn(second, "_threshold");
  const d = await call("compare", {
    project: first.id,
    other: second.id,
    address: f.address,
    otherAddress: g.address,
  });
  assert.equal(d.differingOrdinals, 2, JSON.stringify(d.rows));
  assert(d.rows.some((row) => row[1] === null && row[2][1].startsWith("bl ")));
  assert(
    d.rows.some(
      (row) => row[1]?.[1].startsWith("cmp ") && row[2]?.[1].startsWith("cmp "),
    ),
  );
  assert.equal(
    diffIntervals(first.report, f, second.report, g, 1, 1).items[0].ordinal,
    1,
  );
  const writer = fn(first, "_writer");
  const origins = await call("trace", {
    project: first.id,
    scope: "memory",
    direction: "backward",
    target: writer.address,
    anchor: writer.address,
  });
  const via = (name) =>
    origins.paths.find((p) => p.calls[0].caller === fn(first, name).address);
  assert.equal(via("_first").object.index, 0);
  assert.equal(via("_second").object.index, 2);
  assert.equal(via("_second").value.index, 3);
  assert.equal(via("_choice").object.kind, "unknown");
  assert.equal(via("_outer").calls.length, 2);
  assert.equal(via("_outer").object.index, 4);
  assert.equal(via("_outer").value.value, "42");
  const pseudo = (list) => ({
    pseudocode: list.map((text, k) => ({
      address: "0x" + k.toString(16),
      text,
    })),
  });
  const repeated = diffIntervals(
    {},
    pseudo(["read", "read", "ret"]),
    {},
    pseudo(["read", "ret"]),
    0,
    4,
    "pseudocode",
  );
  assert(repeated.ambiguous && repeated.items[0].ambiguous);
  for (const [parameter, caller] of [
    ["I", "readInt"],
    ["J", "readLong"],
  ]) {
    const descriptor = "(" + parameter + ")I",
      symbol = "_Java_NativeBridge_read__" + parameter;
    const forward = await call("trace", {
      project: java,
      other: first.id,
      scope: "jni",
      target: "read" + descriptor,
    });
    const [match] = forward.rows;
    assert.equal(match.status, "symbol candidate");
    assert.equal(match.candidates[0].symbol, symbol);
    assert.deepEqual(
      match.callers.map((c) => c.name),
      [caller],
    );
    const reverse = await call("trace", {
      project: first.id,
      other: java,
      scope: "jni",
      target: match.candidates[0].address,
    });
    assert.deepEqual(reverse.rows, forward.rows);
  }
  const stub = {
    ...first.report,
    functions: [
      { name: "_Java_NativeBridge_read", address: "0x42" },
      ...first.report.functions,
    ],
  };
  const classReport = {
    language: analyzeJVM(fs.readFileSync("fixtures/jvm/NativeBridge.class")),
  };
  const shared = jniNavigation(classReport, stub, "0x42", true, 8);
  assert.equal(shared.total, 2);
  assert(shared.rows.every((row) => row.status === "ambiguous"));
  const xfile = path.join(tmp, "x86");
  fs.writeFileSync(
    xfile + ".s",
    `.text
.globl _leaf
_leaf:
 movq %rsi,8(%rdi)
 ret
.globl _forward
_forward:
 pushq %rbp
 movq %rdx,%rdi
 movq %rcx,%rsi
 callq _leaf
 popq %rbp
 ret
`,
  );
  run("clang", ["-arch", "x86_64", "-dynamiclib", xfile + ".s", "-o", xfile]);
  const xproject = approve(xfile, "auto");
  const xreport = JSON.parse(run("dist/GhostCLI", [xfile]));
  const leaf = xreport.functions.find((f) => f.name === "_leaf");
  const xtrace = await call("trace", {
    project: xproject,
    scope: "memory",
    direction: "backward",
    target: leaf.address,
    anchor: leaf.address,
  });
  assert.equal(xtrace.paths[0].object.index, 2);
  assert.equal(xtrace.paths[0].value.index, 3);
  run(process.execPath, ["server/admin.mjs", "revoke", first.id]);
  assert(
    (
      await client.callTool({
        name: "ghost_trace",
        arguments: {
          project: java,
          other: first.id,
          scope: "jni",
          target: "read(I)I",
        },
      })
    ).isError,
  );
  console.log(
    "Compiled build diff, ARM64 and x86-64 field origins, JNI overloads, and revoked JNI project access passed.",
  );
} finally {
  await client.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
