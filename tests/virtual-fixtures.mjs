// Assemble small test programs for the resolver dispatcher's wire format.
import fs from "node:fs";
export const wrapper = fs.readFileSync(
  new URL("../fixtures/lua-virtual/resolver_v2.lua", import.meta.url),
  "utf8",
);
export function wrapped(bytes) {
  return wrapper.replace(/"LOL![^"]+"/, '"LOL!' + bytes.toString("hex") + '"');
}
export function assemble({ args = 0, constants = [], code, children = [] }) {
  const parts = [];
  function integer(n, width) {
    const b = Buffer.alloc(width);
    b.writeUIntLE(n, 0, width);
    parts.push(b);
  }
  integer(constants.length, 4);
  for (const v of constants) {
    if (typeof v === "number") {
      integer(2, 1);
      const b = Buffer.alloc(8);
      b.writeDoubleLE(v);
      parts.push(b);
    } else {
      const b = Buffer.from(v, "latin1");
      integer(3, 1);
      integer(b.length, 4);
      parts.push(b);
    }
  }
  integer(args, 1);
  integer(code.length, 4);
  for (const [op, a = 0, b = 0, c = 0, mask = 0] of code) {
    integer(mask << 3, 1);
    for (const v of [op, a, b, c]) integer(v, 2);
  }
  integer(children.length, 4);
  parts.push(...children.map(assemble));
  return Buffer.concat(parts);
}

export const helperWrite = {
  constants: ["callbacks", "add", "e_callbacks", "TEST"],
  code: [
    [14, 5, 0],
    [68, 0, 1, 1],
    [57, 0, 5],
    [108, 1, 1, 0, 2],
    [52, 1, 1, 2, 4],
    [108, 2, 3, 0, 2],
    [52, 2, 2, 4, 4],
    [118, 3, 0],
    [94, 1, 3],
    [14, 6, 2],
    [83],
  ],
  children: [
    {
      constants: ["observed", 1],
      code: [[13, 0], [2, 1, 2, 0, 2], [40, 0, 1, 1, 2], [83]],
    },
    { code: [[20, 0, 0], [33, 0], [83]] },
    {
      constants: ["observed", 1],
      code: [[13, 0], [2, 1, 2, 0, 2], [40, 0, 1, 1, 2], [83]],
    },
  ],
};
