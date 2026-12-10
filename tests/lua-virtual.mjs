import assert from "node:assert/strict";
import fs from "node:fs";
import { analyzeLua } from "../Sources/GhostLua/analyze.mjs";

const source = fs.readFileSync(
  new URL("../fixtures/lua-virtual/resolver_v2.lua", import.meta.url),
  "utf8",
);
const inspect = (s) => analyzeLua(Buffer.from(s)).lua;
const report = inspect(source);
const verification = report.info.virtualRecovery;
assert.equal(verification.status, "decoded", verification.reason);
assert.equal(verification.bytesConsumed, 15782);
assert.equal(verification.functions, 20);
assert.equal(verification.instructionRecords, 1132);
assert.equal(verification.runtimeEquivalence, "unverified");
assert(verification.branchTargetsChecked && verification.readableViewParsed);
const registration = report.callGraph.find(
  (c) => c.kind === "registration" && c.name === "e_callbacks.HITSCAN",
);
assert.equal(registration.pc, 183);
const writes = report.xrefs.filter(
  (x) => x.name === "m_flGoalFeetYaw" && x.access === "write",
);
assert.deepEqual(
  writes.map((x) => [x.function, x.pc]),
  [[registration.target, 112]],
);
assert(
  !report.xrefs.some(
    (x) => x.name === "m_bForceWeaponUpdate" && x.access === "write",
  ),
);
const functions = report.functions.filter(
  (f) => f.kind === "virtual-prototype",
);
assert.equal(functions.flatMap((f) => f.instructions).length, 1132);
assert(
  functions
    .flatMap((f) => f.reconstruction.lines)
    .some((l) => l.text.includes('"Enable Resolver"')),
);
assert(functions.some((f) => f.instructions.some((i) => i.captures?.length)));
assert.equal(
  inspect(source.replace(/"LOL![^"]+"/, '"LOL!01"')).info.virtualRecovery
    .status,
  "unsupported",
);
assert.equal(
  inspect(source.replace("v116<=63", "v116<=62")).info.virtualRecovery,
  undefined,
);
assert.equal(inspect('return "LOL!AA"').info.virtualRecovery, undefined);
console.log(
  "Verified virtual prototypes, readable view, field writer, callback registration and unsupported inputs.",
);

// A different payload under the same dispatcher gets independently decoded.
const minimal = Buffer.alloc(4 + 1 + 4 + 9 + 4);
minimal.writeUInt32LE(1, 5);
minimal.writeUInt16LE(83, 10); // return at PC 1
const withPayload = (bytes) =>
  source.replace(/"LOL![^"]+"/, '"LOL!' + bytes.toString("hex") + '"');
const changed = inspect(withPayload(minimal));
assert.equal(changed.info.virtualRecovery.functions, 1);
assert.equal(changed.info.virtualRecovery.bytesConsumed, minimal.length);
minimal.writeUInt16LE(35, 10); // jump to PC 8 in a one-record function
minimal.writeUInt16LE(7, 14);
assert.match(
  inspect(withPayload(minimal)).info.virtualRecovery.reason,
  /branch/,
);

// Mutate serialized constants and instructions independently of the recognizer.
const pairs = source.match(/"LOL!([^"]+)"/)[1].match(/../g);
const unpacked = [];
let repeat = 1;
for (const pair of pairs) {
  if (pair[1] === "O") repeat = Number(pair[0]);
  else {
    for (let i = 0; i < repeat; i++) unpacked.push(parseInt(pair, 16));
    repeat = 1;
  }
}
const bytes = Buffer.from(unpacked);
const setup = functions.find((f) => f.name === "vm.main.1.0");
const label = "Enable Resolver",
  replacement = "Custom Resolver";
const decodedLine = setup.reconstruction.lines.find((l) =>
  l.text.includes(JSON.stringify(label)),
);
const cipherLoad = setup.instructions[decodedLine.pc - 3];
const cipher = setup.constants[cipherLoad.operands[1] - 1];
const edited = Buffer.from(bytes);
for (let k = 0; k < label.length; k++)
  edited[cipher.offset + 5 + k] ^=
    label.charCodeAt(k) ^ replacement.charCodeAt(k);
function labelStatement(data) {
  const report = inspect(withPayload(data));
  assert.equal(
    report.info.virtualRecovery.status,
    "decoded",
    report.info.virtualRecovery.reason,
  );
  return report.functions
    .find((f) => f.name === setup.name)
    .reconstruction.lines.find((l) => l.pc === decodedLine.pc).text;
}
assert(labelStatement(edited).includes(JSON.stringify(replacement)));
const changedLoop = Buffer.from(edited);
const decoder = functions.find((f) => f.name === "vm.main.0");
changedLoop.writeUInt16LE(31, decoder.instructions[20].offset + 1); // modulo becomes addition
assert(!labelStatement(changedLoop).includes(JSON.stringify(replacement)));
const changedBinding = Buffer.from(edited);
changedBinding.writeUInt16LE(1, functions[0].instructions[18].offset + 5); // capture byte instead of bxor
assert(!labelStatement(changedBinding).includes(JSON.stringify(replacement)));

// A captured helper that its parent or sibling can replace has no static target.
const { assemble, helperWrite } = await import("./virtual-fixtures.mjs");
for (const mutator of ["parent", "sibling"]) {
  const fixture = structuredClone(helperWrite);
  if (mutator === "parent") fixture.code.splice(-1, 0, [13, 5]);
  else {
    fixture.children.push({ code: [[47, 0, 0], [83]] });
    fixture.code.splice(-1, 0, [68, 7, 3, 1], [57, 0, 5]);
  }
  const result = inspect(withPayload(assemble(fixture)));
  assert.equal(result.info.virtualRecovery.status, "decoded");
  assert(
    !result.callGraph.some(
      (edge) => edge.confidence === "static captured closure",
    ),
  );
}
