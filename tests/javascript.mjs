import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeJavaScript } from "../Sources/GhostJavaScript/analyze.mjs";

const text = readFileSync(
  new URL("../fixtures/javascript.js", import.meta.url),
);
const source = analyzeJavaScript(text);
assert(
  source.transformations.every(
    (edit) => text.subarray(edit.start, edit.end).toString() === edit.original,
  ),
);
assert.equal(source.functions.length, 2);
assert(source.references.find((row) => row.name === "scale")?.binding);
assert.equal(source.transformations.length, 3);
const code = await import(
  "data:text/javascript;base64," + text.toString("base64")
);
const simplified = await import(
  "data:text/javascript;base64," +
    Buffer.from(source.simplifiedSource).toString("base64")
);
for (const input of [-17, 0, 42, 2 ** 23])
  assert.deepEqual(code.calculate(input), simplified.calculate(input));

const spans = Buffer.from('const glyph = "𝄞"; const value = 1+2;');
const unicode = analyzeJavaScript(spans);
assert.equal(
  spans
    .subarray(unicode.transformations[0].start, unicode.transformations[0].end)
    .toString(),
  "1+2",
);
const dynamic = analyzeJavaScript(Buffer.from("let a=1; eval('a'); a;"));
assert.equal(dynamic.info.status, "partial");
assert(dynamic.references.every((row) => row.binding === null));
assert.throws(() => analyzeJavaScript(Buffer.from("const =")));
assert.throws(() => analyzeJavaScript(Buffer.from([255, 254])), /not valid UTF-8/);
assert.throws(() => analyzeJavaScript(Buffer.alloc(262145, 32)));
for (let i = 0; i < 96; i++) {
  const changed = Buffer.from(text);
  changed[(i * 97 + 5) % changed.length] ^= (i * 31) & 255;
  try {
    const result = analyzeJavaScript(changed);
    assert(result.ast.length <= 8192);
  } catch (error) {
    assert(error instanceof SyntaxError || /not valid UTF-8/.test(error.message), error);
  }
}
console.log(
  "PASS JavaScript scopes, 4 semantic cases, byte ranges, unsupported binding diagnostics and 96 seeded mutations",
);
