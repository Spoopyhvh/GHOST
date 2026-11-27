// Interpret the bounded text representation emitted by Apple's LLVM dwarfdump.
// Unresolved references and dynamic location expressions stay absent.
export function declarations(dump) {
  const stack = [],
    entities = [];
  const text = (attrs, key) =>
    attrs[key]?.match(/"([^"]{1,512})"\s*\)$/)?.[1] ?? null;
  const numeric = (s) => s?.match(/^\((0x[0-9a-f]+|[0-9]+)\)$/i)?.[1];
  let node;
  function finish() {
    if (!node) return;
    const { tag, attrs, id } = node,
      name = text(attrs, "name"),
      type = text(attrs, "type");
    const parent = stack.at(-2),
      procedure = stack.findLast((n) => n.tag === "subprogram");
    const low = numeric(attrs.low_pc);
    if (tag === "subprogram" && low)
      node.address = "0x" + BigInt(low).toString(16);
    let category,
      owner = null,
      data;
    if (tag === "subprogram" && node.address) {
      category = "function";
      owner = node.address;
      data = {
        address: owner,
        name,
        returnType: type,
        linkage: text(attrs, "linkage_name"),
      };
    } else if (
      (tag === "structure_type" || tag === "class_type") &&
      name &&
      numeric(attrs.byte_size)
    ) {
      category = "structure";
      owner = id;
      data = { id, name, kind: tag, bytes: Number(numeric(attrs.byte_size)) };
    } else if (
      tag === "member" &&
      parent &&
      ["structure_type", "class_type"].includes(parent.tag)
    ) {
      const offset = numeric(attrs.data_member_location);
      category = "member";
      owner = parent.id;
      data = {
        structure: owner,
        name,
        type,
        byteOffset: offset === undefined ? null : Number(offset),
      };
    } else if (
      ((tag === "formal_parameter" && parent?.tag === "subprogram") ||
        tag === "variable") &&
      procedure?.address
    ) {
      category = tag === "variable" ? "local" : "parameter";
      owner = procedure.address;
      data = { function: owner, name, type };
    }
    if (category) {
      if (entities.length >= 65536)
        throw Error("Debug declaration limit exceeded");
      entities.push({ category, owner, data });
    }
  }
  for (const line of dump.split("\n")) {
    const match = /^(0x[0-9a-f]+):(\s+)(DW_TAG_[a-z_]+|NULL)\s*$/i.exec(line);
    if (match) {
      finish();
      node = null;
      const depth = match[2].length;
      while (stack.length && stack.at(-1).depth >= depth) stack.pop();
      if (match[3] !== "NULL") {
        if (stack.length >= 128) throw Error("DWARF nesting limit exceeded");
        node = { depth, id: match[1], tag: match[3].slice(7), attrs: {} };
        stack.push(node);
      }
    } else if (node) {
      const a =
        /^\s+DW_AT_(name|type|low_pc|byte_size|data_member_location|linkage_name)\s+(.{1,1024})$/.exec(
          line,
        );
      if (a) node.attrs[a[1]] = a[2];
    }
  }
  finish();
  return entities;
}
