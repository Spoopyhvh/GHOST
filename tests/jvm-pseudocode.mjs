import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeJVM } from "../Sources/GhostJVM/analyze.mjs";

const bytes = readFileSync(new URL("../fixtures/jvm/IntegerMath.class", import.meta.url));
const methods = new Map(analyzeJVM(bytes).functions.map(method => [method.name, method]));
const goldens = {
  addOne: ["int v0 = arg0 + 1;", "return v0;"],
  post: ["int v0 = arg0 + 1;", "int v1 = arg0 - v0;", "return v1;"],
  assign: ["int v0 = arg0 * 7;", "int v1 = arg0 - 9;", "int v2 = v0 + v1;", "int v3 = v2 + v1;", "return v3;"],
  last: ["return arg2;"],
  bits: ["int v0 = arg0 << arg1;", "int v1 = arg0 >> arg1;", "int v2 = v0 & v1;", "int v3 = arg0 >>> arg1;",
    "int v4 = arg0 ^ v3;", "int v5 = v2 | v4;", "return v5;"],
  signed: ["int v0 = -(arg0);", "int v1 = v0 * 100003;", "int v2 = v1 / arg1;", "int v3 = arg0 % arg1;",
    "int v4 = v2 + v3;", "int v5 = v4 - 300;", "return v5;"],
  narrow: ["int v0 = (byte) arg0;", "int v1 = (short) arg0;", "int v2 = v0 + v1;", "int v3 = (char) arg0;",
    "int v4 = v2 - v3;", "return v4;"],
  discard: ["int v0 = arg0 / arg1;", "return;"],
};
for (const [name, expected] of Object.entries(goldens)) {
  const method = methods.get(name);
  assert.equal(method.pseudocode.status, "straight-line", name);
  assert.deepEqual(method.pseudocode.lines.map(line => line.text), expected, name);
}

const predicates = ["eq", "ne", "lt", "ge", "gt", "le"];
const predicateNames = ["zero", "pair"].flatMap(prefix =>
  predicates.map(op => prefix + op[0].toUpperCase() + op.slice(1)));
const structured = ["branch", "returns", "merge", "override", ...predicateNames];
const predicateOps = new Set();
for (const name of structured) {
  const method = methods.get(name);
  assert.equal(method.pseudocode.status, "structured", name);
  const conditional = method.instructions.find(row => row.mnemonic.startsWith("if"));
  assert.ok(method.pseudocode.lines.some(line =>
    line.offset === conditional.offset && /\bif\s*\(/.test(line.text)), name);
  if (predicateNames.includes(name)) predicateOps.add(conditional.mnemonic);
}
assert.deepEqual(predicateOps, new Set(predicates.flatMap(op => ["if" + op, "if_icmp" + op])));

const recoveredNames = [...Object.keys(goldens), ...structured];
for (const name of recoveredNames) {
  const method = methods.get(name);
  for (const line of method.pseudocode.lines) {
    const row = method.instructions.find(row => row.offset === line.offset);
    assert.ok(row, name + " offset " + line.offset);
    assert.equal(line.operation, row.mnemonic);
    assert.equal(line.address, row.address);
    assert.equal(line.fileOffset, method.codeFileOffset + row.offset);
    assert.equal(bytes[line.fileOffset], row.opcode);
  }
}
assert.deepEqual(methods.get("addOne").pseudocode.lines.map(line => [line.offset, line.operation]),
  [[2, "iadd"], [3, "ireturn"]]);
assert.deepEqual(methods.get("<init>").pseudocode.lines.map(line => line.text), ["super();", "return;"]);
assert.ok(methods.get("loop").pseudocode.lines.some(line => line.text.startsWith("while (")));
for (const [name, reason] of [["handler", /handler/i]]) {
  const pseudo = methods.get(name).pseudocode;
  assert.equal(pseudo.status, "unavailable", name);
  assert.match(pseudo.reason, reason);
  assert.deepEqual(pseudo.lines, []);
}

// Both predecessors must agree on stack height and initialize every local read at the join.
for (const [name, offset, replacement, reason] of [
  ["branch", 9, 0x00, /stack heights/],        // nop omits the value from one arm
  ["merge", 15, 0x57, /initialized local/], // pop discards the value for slot 2
]) {
  const changed = Buffer.from(bytes);
  changed[methods.get(name).codeFileOffset + offset] = replacement;
  const result = analyzeJVM(changed).functions.find(fn => fn.name === name).pseudocode;
  assert.equal(result.status, "unavailable");
  assert.match(result.reason, reason);
  assert.deepEqual(result.lines, []);
}

// Replacing the unused local store with pop preserves the original observable exceptions.
const popped = Buffer.from(bytes);
const store = methods.get("discard").instructions.find(row => row.mnemonic === "istore_2");
popped[store.fileOffset] = 0x57;
const drop = analyzeJVM(popped).functions.find(method => method.name === "discard");
assert.deepEqual(drop.pseudocode, methods.get("discard").pseudocode);

const jdk = process.env.GHOST_JDK17;
if (jdk) {
  const dir = mkdtempSync(join(tmpdir(), "ghost-jvm-lift-"));
  try {
    writeFileSync(join(dir, "IntegerMath.class"), bytes);
    const types = { I: "int", J: "long", D: "double", V: "void" };
    const source = recoveredNames.map(name => {
      const method = methods.get(name);
      const params = method.signature.parameters.map((type, i) => types[type] + " arg" + i);
      const body = method.pseudocode.lines.map(line => "    " + line.text).join("\n");
      return `  public ${method.accessFlags & 8 ? "static " : ""}${types[method.signature.returnType]} ${name}(${params.join(", ")}) {\n${body}\n  }`;
    });
    writeFileSync(join(dir, "Recovered.java"), "public class Recovered {\n" + source.join("\n") + "\n}");
    writeFileSync(join(dir, "Compare.java"), `
import java.lang.reflect.*;
import java.util.*;
public class Compare {
    static Object outcome(Method m, Object target, Object[] args) throws Exception {
        try { return m.invoke(target, args); }
        catch (InvocationTargetException failure) { return failure.getCause().getClass(); }
    }
    public static void main(String[] names) throws Exception {
        int[] values = {0, 1, -1, 17, -17, 31, 32, 33, 128, 32768, Integer.MIN_VALUE, Integer.MAX_VALUE};
        int comparisons = 0;
        for (String name : names) {
            Method m = Arrays.stream(IntegerMath.class.getDeclaredMethods())
                .filter(method -> method.getName().equals(name)).findFirst().orElseThrow();
            Method r = Recovered.class.getDeclaredMethod(name, m.getParameterTypes());
            int[] secondInputs = m.getParameterCount() == 2 ? values : new int[]{0};
            for (int x : values) for (int y : secondInputs) {
                Object[] input = name.equals("last") ? new Object[]{1L, 2.0, x}
                    : m.getParameterCount() == 1 ? new Object[]{x} : new Object[]{x, y};
                Object expected = outcome(m, new IntegerMath(), input);
                Object actual = outcome(r, new Recovered(), input);
                if (!Objects.equals(actual, expected))
                    throw new AssertionError(name + Arrays.toString(input) + ": " + actual + " != " + expected);
                comparisons++;
            }
        }
        System.out.println(comparisons);
    }
}`);
    execFileSync(join(jdk, "bin/javac"), ["--release", "17", "-classpath", dir, "Compare.java", "Recovered.java"], { cwd: dir });
    const count = execFileSync(join(jdk, "bin/java"), ["-cp", dir, "Compare", ...recoveredNames], { encoding: "utf8" }).trim();
    const expected = recoveredNames.reduce((sum, name) => sum + (methods.get(name).signature.parameters.length === 2 ? 144 : 12), 0);
    assert.equal(Number(count), expected);
    console.log("JVM pseudocode differential comparisons:", count);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log("JVM pseudocode goldens passed");
