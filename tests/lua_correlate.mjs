import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeSource } from "../Sources/GhostLua/source.mjs";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";
import { correlateLuaSource } from "../Sources/GhostLua/correlate.mjs";

const read = (name) =>
  readFileSync(new URL("../fixtures/lua-bytecode/" + name, import.meta.url));
const source = analyzeSource(read("closures.lua"));
const versions = [
  "lua-5.1.5",
  "lua-5.2.4",
  "lua-5.3.6",
  "lua-5.4.8",
  "luajit-2.0",
  "luajit-2.1",
];
for (const version of versions) {
  const bytecode = analyzeBytecode(read(version + ".luac"));
  const page = correlateLuaSource(source, bytecode, {
    limit: 3,
    sourceName: "closures.lua",
  });
  assert.equal(page.status, "candidates");
  assert.equal(page.filenameAgreement, true);
  assert.equal(page.pairedPrototypes, source.functions.length);
  assert.equal(page.items.length, 3);
  assert.equal(page.next, 3);
  const more = correlateLuaSource(source, bytecode, { offset: page.next });
  assert.notDeepEqual(page.items[0], more.items[0]);
  assert(
    page.items.every((item) => item.line > 0 && item.instructionOffset > 0),
  );
  const fn = bytecode.functions.find((fn) => fn.parent !== null);
  const single = correlateLuaSource(source, bytecode, { functionId: fn.id });
  assert(
    single.items.length > 0 &&
      single.items.every((item) => item.bytecodeFunction === fn.id),
  );
  assert.equal(
    correlateLuaSource(source, bytecode, { sourceName: "unrelated.lua" })
      .status,
    "unavailable",
  );
  assert.equal(
    correlateLuaSource(
      source,
      analyzeBytecode(read(version + "-stripped.luac")),
    ).status,
    "unavailable",
  );
  const ambiguous = structuredClone(source);
  ambiguous.functions.push({ ...ambiguous.functions[1], id: "f99" });
  assert(
    correlateLuaSource(ambiguous, bytecode).pairedPrototypes <
      page.pairedPrototypes,
  );
}
console.log(
  "Passed six debug-enabled Lua source/chunk correlations and stripped, mismatch, ambiguity and paging checks",
);
