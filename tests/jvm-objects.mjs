import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeJVM } from "../Sources/GhostJVM/analyze.mjs";

const fixtures = fileURLToPath(new URL("../fixtures/jvm/", import.meta.url));
const bytes = readFileSync(join(fixtures, "ObjectLab.class"));
const primitives = { B: "byte", C: "char", D: "double", F: "float", I: "int", J: "long", S: "short", Z: "boolean", V: "void" };
const typeName = raw => {
  const depth = /^\[*/.exec(raw)[0].length, base = raw.slice(depth);
  return (primitives[base] ?? base.slice(1, -1).replaceAll("/", ".")) + "[]".repeat(depth);
};

// Every line must point at the instruction it came from.
function checkProvenance(report, data) {
  for (const fn of report.functions) for (const line of fn.pseudocode.lines) {
    const row = fn.instructions.find(r => r.offset === line.offset);
    assert.ok(row, fn.name + " " + line.text);
    assert.equal(line.operation, row.mnemonic);
    assert.equal(line.fileOffset, row.fileOffset);
    assert.equal(data[line.fileOffset], row.mnemonic.endsWith("_w") && row.opcode === 0xc4 ? 0xc4 : row.opcode);
  }
}

function rebuild(report, name) {
  const fields = report.fields.map(f => `  ${f.accessFlags & 8 ? "static " : ""}${typeName(f.signature)} ${f.name};`);
  const methods = report.functions.map(fn => {
    assert.notEqual(fn.pseudocode.status, "unavailable", fn.name + ": " + fn.pseudocode.reason);
    const body = fn.pseudocode.lines.map(l => "    " + l.text).join("\n");
    if (fn.name === "<clinit>") return "  static {\n" + body.replace(/\n? *return;$/, "") + "\n  }";
    const parameters = fn.signature.parameters.map((t, i) => typeName(t) + " arg" + i).join(", ");
    const head = fn.name === "<init>" ? name : typeName(fn.signature.returnType) + " " + fn.name;
    return `  ${fn.accessFlags & 1 ? "public " : ""}${fn.accessFlags & 8 ? "static " : ""}${head}(${parameters}) {\n${body}\n  }`;
  });
  return `@SuppressWarnings({"rawtypes","unchecked"})\npublic class ${name} {\n${fields.join("\n")}\n${methods.join("\n")}\n}\n`
    // javac reserves this prefix for the lambdas it generates itself.
    .replaceAll("lambda$", "recovered$");
}

const report = analyzeJVM(bytes);
checkProvenance(report, bytes);
const get = name => report.functions.find(fn => fn.name === name).pseudocode.lines.map(l => l.text);
assert.deepEqual(get("link"), ["this.next = arg0;", "return this;"]);
assert.deepEqual(get("hit"), ["ObjectLab.calls = ObjectLab.calls + 1;",
  "ObjectLab.trace.append(arg0).append(';');", "return arg0;"]);
assert.deepEqual(get("testLogic").slice(0, 1),
  ['boolean l0 = ObjectLab.ask("x", arg0 > 0) && ObjectLab.ask("y", arg1 > 0) || ObjectLab.ask("z", arg0 == arg1);']);
assert.deepEqual(get("testShortCircuitLoop").filter(text => text.includes("while")),
  ["while (l0 < l2.length && l2[l0] != 0 && (l2[l0] > 0 || l1 < 2)) {"]);

// Names that Java source cannot contain must not be able to imitate code.
{
  const hostile = Buffer.from(bytes), at = hostile.indexOf("\u0000\u0004bump", 0, "latin1");
  assert(at > 0);
  hostile.write("a;\nb", at + 2, "latin1");
  const texts = analyzeJVM(hostile).functions.flatMap(fn => fn.pseudocode.lines.map(l => l.text));
  assert(texts.some(text => text.includes("a\\u003b\\u000ab()")));
  assert(!texts.some(text => /[\r\n]/.test(text)));
}

const jdk = process.env.GHOST_JDK17;
if (jdk) {
  const root = mkdtempSync(join(tmpdir(), "ghost-jvm-objects-"));
  try {
    writeFileSync(join(root, "Outcomes.java"), `
import java.lang.reflect.*;
import java.util.*;
public class Outcomes {
  public static void main(String[] a) throws Exception {
    int[] values = {0, 1, 2, 3, 5, 6, 7, 11, 17, 32, -1, -17, 1000, Integer.MIN_VALUE, Integer.MAX_VALUE};
    Method[] methods = Arrays.stream(ObjectLab.class.getMethods()).filter(m -> m.getName().startsWith("test"))
      .sorted(Comparator.comparing(Method::getName)).toArray(Method[]::new);
    Field calls = ObjectLab.class.getDeclaredField("calls"), trace = ObjectLab.class.getDeclaredField("trace");
    calls.setAccessible(true); trace.setAccessible(true);
    StringBuilder out = new StringBuilder();
    for (Method m : methods) for (int x : values) for (int y : values) {
      calls.setInt(null, 0); trace.set(null, new StringBuilder());
      String result;
      try { Object r = m.invoke(null, x, y); result = r == null ? "null" : r.getClass().getName() + "=" + (r instanceof Object[] ? "array" : r); }
      catch (InvocationTargetException e) {
        // Helpful NullPointerException text names locals, which the rebuild renames.
        Throwable t = e.getCause(); result = t.getClass().getName() + (t instanceof NullPointerException ? "" : ":" + t.getMessage()); }
      out.append(m.getName()).append(' ').append(x).append(' ').append(y).append(" -> ").append(result.replace("\\n", "\\\\n"))
        .append(" / ").append(calls.getInt(null)).append(' ').append(trace.get(null)).append('\\n');
    }
    System.out.write(out.toString().getBytes("UTF-8")); System.out.flush();
  }
}`);
    const run = (tool, args) => execFileSync(join(jdk, "bin", tool), args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
    let compared = 0;
    // String concatenation and lambdas compile differently before Java 9.
    for (const release of ["8", "17"]) {
      const original = mkdtempSync(join(root, "original-")), recovered = mkdtempSync(join(root, "recovered-"));
      run("javac", ["-nowarn", "-encoding", "UTF-8", "--release", release, "-d", original, join(fixtures, "ObjectLab.java"), join(root, "Outcomes.java")]);
      const data = readFileSync(join(original, "ObjectLab.class")), live = analyzeJVM(data);
      checkProvenance(live, data);
      writeFileSync(join(recovered, "ObjectLab.java"), rebuild(live, "ObjectLab"));
      if (process.env.GHOST_KEEP) writeFileSync(join(process.env.GHOST_KEEP, "ObjectLab" + release + ".java"), rebuild(live, "ObjectLab"));
      try { run("javac", ["-nowarn", "-encoding", "UTF-8", "-d", recovered, join(recovered, "ObjectLab.java"), join(root, "Outcomes.java")]); }
      catch (error) { throw Error("Recovered Java did not compile:\n" + error.stderr.slice(0, 6000)); }
      const expected = run("java", ["-cp", original, "Outcomes"]).split("\n"), actual = run("java", ["-cp", recovered, "Outcomes"]).split("\n");
      assert.equal(actual.length, expected.length);
      expected.forEach((line, i) => assert.equal(actual[i], line));
      compared += expected.length - 1;
    }
    console.log("JVM object differential comparisons:", compared);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
console.log("JVM object pseudocode passed");
