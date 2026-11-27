const top = 1n << 64n;
const hexadecimal = /^0x[0-9a-f]{1,16}$/i;
const hex = (value) => "0x" + value.toString(16);
const number = (value) => {
  if (typeof value !== "string" || !hexadecimal.test(value))
    throw Error("Invalid unsigned address");
  return BigInt(value);
};

const formats = {
  "Mach-O 64": (report) => report.segments ?? [],
  ELF64: (report) =>
    (report.segments ?? []).filter((row) => row.name === "PH_1"),
  "PE32+": (report) => report.sections ?? [],
  PE32: (report) => report.sections ?? [],
  Raw: (report) => report.sections ?? [],
};

function mergeConflicts(regions, diagnostics) {
  const candidates = regions.filter((region) => region.top > region.bottom);
  candidates.sort((a, b) =>
    a.bottom < b.bottom ? -1 : a.bottom > b.bottom ? 1 : a.index - b.index,
  );
  let longest = null;
  for (const region of candidates) {
    if (longest && region.bottom < longest.top) {
      region.problems.push("page-overlap");
      if (!longest.problems.includes("page-overlap"))
        longest.problems.push("page-overlap");
      diagnostics.push({
        code: "page-overlap",
        address: hex(region.bottom),
        regions: [longest.index, region.index],
      });
    }
    if (!longest || region.top > longest.top) longest = region;
  }
}

export function inspectImage(report, sourceSize, options = {}) {
  const { pageSize = 4096, maxMappedBytes = 64 * 1024 * 1024 } = options;
  if (
    ![4096, 16384].includes(pageSize) ||
    !Number.isInteger(maxMappedBytes) ||
    maxMappedBytes < pageSize ||
    maxMappedBytes > 256 * 1024 * 1024
  )
    throw Error("Invalid page size or image map budget");
  if (!Number.isSafeInteger(sourceSize) || sourceSize < 0)
    throw Error("Missing captured input length");
  const format = report.info.format;
  if (!Object.hasOwn(formats, format))
    throw Error("Selected project has no native image map");
  const candidates = formats[format](report);
  if (candidates.length > 4096) throw Error("Image contains too many regions");
  const diagnostics = [];
  const page = BigInt(pageSize);
  const regions = candidates.map((item, index) => {
    const start = number(item.address),
      size = number(item.size);
    const fileOffset = number(item.offset),
      fileSize = number(item.fileSize);
    const flags = item.permissions;
    const problems = [];
    if (!Number.isInteger(flags) || flags < 0 || flags > 7)
      problems.push("invalid-permissions");
    if ((flags & 6) === 6) problems.push("writable-executable");
    if (size > top - start) problems.push("virtual-range-overflow");
    if (fileSize > size) problems.push("file-exceeds-virtual-range");
    if (fileSize && fileOffset + fileSize > BigInt(sourceSize))
      problems.push("file-range-outside-capture");
    const reserved = flags === 0 && fileSize === 0n && size > 0n;
    const bottom = (start / page) * page;
    const roundedEnd = size
      ? ((start + size + page - 1n) / page) * page
      : bottom;
    const topOfRegion = !reserved && roundedEnd <= top ? roundedEnd : bottom;
    return {
      index,
      name: item.name,
      start,
      size,
      fileOffset,
      fileSize,
      flags,
      bottom,
      top: topOfRegion,
      problems,
      reserved,
    };
  });
  mergeConflicts(regions, diagnostics);
  let planned = 0n;
  const items = regions.map((region) => {
    if (!region.problems.length && !region.reserved) {
      const length = region.top - region.bottom;
      if (planned + length > BigInt(maxMappedBytes))
        region.problems.push("mapped-byte-budget");
      else planned += length;
    }
    return {
      index: region.index,
      name: region.name,
      address: hex(region.start),
      size: hex(region.size),
      offset: hex(region.fileOffset),
      fileSize: hex(region.fileSize),
      zeroFill: hex(
        region.size >= region.fileSize ? region.size - region.fileSize : 0n,
      ),
      permissions:
        (region.flags & 1 ? "r" : "-") +
        (region.flags & 2 ? "w" : "-") +
        (region.flags & 4 ? "x" : "-"),
      status: region.problems.length
        ? "blocked"
        : region.reserved
          ? "reservation"
          : region.size
            ? "file-plan"
            : "empty",
      problems: region.problems,
    };
  });
  const requirements = {
    recordedRelocations: report.relocations?.length ?? 0,
    fixupCommands: (report.metadata?.linkedit ?? []).filter(
      (row) => row.name === "LC_DYLD_CHAINED_FIXUPS",
    ).length,
    recordedImports: (report.symbols ?? []).filter(
      (row) => row.kind === "import",
    ).length,
  };
  return {
    format,
    architecture: report.info.architecture,
    pageSize,
    maxMappedBytes,
    mappedBytes: Number(planned),
    status: !items.length
      ? "no-loadable-regions"
      : items.some((row) => row.problems.length)
        ? "partial"
        : "inspected",
    provenance: "GhostCore captured executable metadata",
    scope:
      "Static image mapping plan. Relocations and imports are observations and are unapplied.",
    requirements,
    diagnostics,
    items,
  };
}

export function translateImage(plan, address, length) {
  const start = number(address);
  if (
    !Number.isInteger(length) ||
    length < 1 ||
    length > 4096 ||
    start + BigInt(length) > top
  )
    throw Error("Expected a virtual range of 1 to 4096 bytes");
  const matches = plan.items.filter((row) => {
    const base = number(row.address);
    return start >= base && start + BigInt(length) <= base + number(row.size);
  });
  if (matches.length !== 1)
    return {
      status: matches.length ? "ambiguous" : "outside-map",
      fileOffset: null,
    };
  const row = matches[0];
  const delta = start - number(row.address);
  if (row.status !== "file-plan")
    return { status: row.status, region: row.index, fileOffset: null };
  const backing = number(row.fileSize);
  if (delta >= backing)
    return { status: "zero-fill", region: row.index, fileOffset: null };
  if (delta + BigInt(length) > backing)
    return { status: "mixed-backing", region: row.index, fileOffset: null };
  return {
    status: "file-backed",
    region: row.index,
    fileOffset: hex(number(row.offset) + delta),
  };
}
