import { openSync, fstatSync, readSync, closeSync, constants } from "node:fs";
import { compareExpressions, exploreDecisionTree } from "./proof.mjs";

export async function runProof(command, path) {
  if (!path || !["compare", "explore", "compare-memory"].includes(command))
    throw Error(
      "Use GhostProof compare, compare-memory, or explore with a JSON specification",
    );
  const bytes = Buffer.alloc(32769);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let pos = 0;
  try {
    if (!fstatSync(fd).isFile())
      throw Error("Choose a regular JSON specification");
    while (pos < bytes.length) {
      const count = readSync(fd, bytes, pos, bytes.length - pos, null);
      if (!count) break;
      pos += count;
    }
  } finally {
    closeSync(fd);
  }
  if (!pos || pos === bytes.length)
    throw Error("Specification must be 1 to 32 KiB");
  const spec = JSON.parse(bytes.subarray(0, pos));
  const operation =
    command === "compare"
      ? compareExpressions
      : command === "explore"
        ? exploreDecisionTree
        : (await import("./memory.mjs")).compareMemory;
  const result = await operation(spec);
  console.log(JSON.stringify(result));
}
