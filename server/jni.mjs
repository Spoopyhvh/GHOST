// JNI design specification, "Resolving Native Method Names". Escaping is
// defined over UTF-16 code units, including individual surrogate halves.
function escapeName(name) {
  if (/(?:^|\/)[0-3]/.test(name)) return null;
  return name.replace(
    /[^A-Za-z0-9]/g,
    (c) =>
      ({ "/": "_", _: "_1", ";": "_2", "[": "_3" })[c] ??
      "_0" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
export function jniNavigation(java, native, target, reverse, limit) {
  if (
    java.language?.info.kind !== "jvm" ||
    native.language ||
    native.lua ||
    !native.functions
  )
    throw Error("JNI traces require a JVM class and a native project");
  const { info, functions, constants } = java.language;
  const pool = new Map(constants.map((c) => [c.index, c]));
  const utf = (i) => (pool.get(i)?.truncated ? undefined : pool.get(i)?.value);
  const className =
    utf(pool.get(info.classIndex)?.references?.[0]) ??
    (info.name.length < 256 ? info.name : null);
  const sites = new Map();
  for (const f of functions)
    for (const i of f.instructions ?? []) {
      if (
        ![
          "invokevirtual",
          "invokestatic",
          "invokeinterface",
          "invokespecial",
        ].includes(i.mnemonic)
      )
        continue;
      const [owner, nt] = pool.get(i.constantIndex)?.references ?? [];
      if (utf(pool.get(owner)?.references?.[0]) !== className) continue;
      const [n, d] = pool.get(nt)?.references ?? [];
      const k = JSON.stringify([utf(n), utf(d)]),
        calls = sites.get(k) ?? [];
      calls.push({
        method: f.id,
        name: f.name,
        descriptor: f.descriptor,
        pc: i.offset,
        fileOffset: i.fileOffset,
      });
      sites.set(k, calls);
    }
  const byName = new Map();
  for (const fn of native.functions) {
    const name = native.info.format?.includes("Mach-O")
      ? fn.name?.replace(/^_/, "")
      : fn.name;
    const list = byName.get(name) ?? [];
    list.push({ address: fn.address, symbol: fn.name });
    byName.set(name, list);
  }
  const methods = functions
      .filter((f) => f.accessFlags & 0x0100)
      .map((f) => ({
        ...f,
        name: utf(f.nameIndex) ?? (f.name.length < 256 ? f.name : null),
        descriptor:
          utf(f.descriptorIndex) ??
          (f.descriptor.length < 256 ? f.descriptor : null),
      })),
    rows = [];
  for (const f of methods) {
    if (!reverse && ![f.id, f.name + f.descriptor].includes(target)) continue;
    if (!className || !f.name || !f.descriptor) continue;
    const parts = [
      className,
      f.name,
      f.descriptor.slice(1, f.descriptor.indexOf(")")),
    ].map(escapeName);
    if (parts.includes(null)) continue;
    const short = "Java_" + parts[0] + "_" + parts[1],
      long = short + "__" + parts[2];
    const candidates = byName.get(short) ?? byName.get(long) ?? [];
    if (
      reverse &&
      !candidates.some((c) => c.address === target || c.symbol === target)
    )
      continue;
    const ambiguous =
      candidates.length > 1 ||
      (candidates.length &&
        methods.some(
          (m) =>
            m !== f &&
            m.name === f.name &&
            (byName.has(short) ||
              m.descriptor?.split(")")[0] === f.descriptor.split(")")[0]),
        ));
    const callers = sites.get(JSON.stringify([f.name, f.descriptor])) ?? [];
    rows.push({
      method: f.id,
      class: className,
      name: f.name,
      descriptor: f.descriptor,
      fileOffset: f.fileOffset,
      status: ambiguous
        ? "ambiguous"
        : candidates.length
          ? "symbol candidate"
          : "unresolved",
      candidates: candidates.slice(0, limit),
      callers: callers.slice(0, limit),
      candidateCount: candidates.length,
      callerCount: callers.length,
    });
  }
  return {
    rows: rows.slice(0, limit),
    total: rows.length,
    limits: [
      "Conventional JNI symbols and references in the selected class. Runtime registration, dispatch, library loading and symbol visibility are unverified.",
    ],
  };
}
