import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { inspectImage, translateImage } from "../Sources/GhostVM/image.mjs";

const object = "fixtures/branches-fat";
for (const slice of ["0", "1"]) {
  const report = JSON.parse(execFileSync("dist/GhostCLI", [object, "auto", slice]));
  const plan = inspectImage(report, statSync(object).size);
  assert(plan.items.some((row) => row.status === "reservation"));
  const inst = report.instructions[0];
  assert.equal(translateImage(plan, inst.address, inst.size).fileOffset, inst.offset);
  assert(plan.requirements.recordedImports >= 1);
}

const report = {
  info: { format: "ELF64", architecture: "x86_64" },
  segments: [
    { name: "PH_4", address: "0x0", size: "0x10", offset: "0x0", fileSize: "0x10", permissions: 1 },
    { name: "PH_1", address: "0x10000", size: "0x1020", offset: "0x20", fileSize: "0x20", permissions: 5 },
    { name: "PH_1", address: "0x30000", size: "0x10", offset: "0x0", fileSize: "0x10", permissions: 7 },
    { name: "PH_1", address: "0x40000", size: "0x100", offset: "0xf0", fileSize: "0x20", permissions: 3 },
  ],
};
let plan = inspectImage(report, 256);
assert.equal(plan.items.length, 3);
assert.deepEqual(plan.items[1].problems, ["writable-executable"]);
assert.deepEqual(plan.items[2].problems, ["file-range-outside-capture"]);
assert.equal(translateImage(plan, "0x10000", 32).fileOffset, "0x20");
assert.equal(translateImage(plan, "0x1001f", 2).status, "mixed-backing");
assert.equal(translateImage(plan, "0x10020", 1).status, "zero-fill");
assert.equal(translateImage(plan, "0x0", 1).status, "outside-map");
assert.equal(inspectImage(report, 256, { maxMappedBytes: 4096 }).mappedBytes, 0);
report.segments.push({ ...report.segments[1], address: "0x11020", size: "0x20" });
plan = inspectImage(report, 256);
assert.equal(plan.diagnostics.length, 1);
assert.equal(translateImage(plan, "0x10010", 1).status, "blocked");
assert.throws(() => translateImage(plan, "0xffffffffffffffff", 2));
console.log("PASS native static image maps, FAT offsets, ELF load selection, W^X, conflict and file/address bounds");
