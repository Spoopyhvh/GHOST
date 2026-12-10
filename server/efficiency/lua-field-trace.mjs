// Walk backward from a writer along recovered calls. Keep one shortest
// witness per registration, even if helpers call each other recursively.
export function luaFieldTrace(lua, field, depth, maxNodes) {
  const incoming = new Map();
  for (const site of lua.callGraph) {
    if (!["call", "registration"].includes(site.kind) || !site.target) continue;
    const sites = incoming.get(site.target) ?? [];
    sites.push(site);
    incoming.set(site.target, sites);
  }
  const writes = lua.xrefs.filter(
    (x) =>
      x.kind === "field" &&
      x.name === field &&
      x.access === "write" &&
      x.pc != null,
  );
  let truncated = writes.length > maxNodes;
  const rows = writes.slice(0, maxNodes).map((write) => {
    const queue = [{ fid: write.function, path: [] }],
      seen = new Set([write.function]),
      registrations = [];
    for (let i = 0; i < queue.length; i++) {
      const { fid, path } = queue[i];
      for (const site of incoming.get(fid) ?? []) {
        if (site.kind === "registration") {
          if (registrations.length === maxNodes) {
            truncated = true;
            break;
          }
          registrations.push({
            function: site.from,
            pc: site.pc,
            event: site.name,
            callback: fid,
            ref: "luasource:" + site.from,
            calls: path,
          });
        } else if (!seen.has(site.from)) {
          if (path.length >= depth || queue.length >= maxNodes) {
            truncated = true;
            continue;
          }
          seen.add(site.from);
          queue.push({
            fid: site.from,
            path: [
              {
                from: site.from,
                to: fid,
                pc: site.pc,
                ref: "luasource:" + site.from,
              },
              ...path,
            ],
          });
        }
      }
    }
    return {
      function: write.function,
      pc: write.pc,
      field,
      access: "write",
      ref: "luasource:" + write.function,
      registrations,
    };
  });
  return { rows, total: writes.length, truncated };
}
