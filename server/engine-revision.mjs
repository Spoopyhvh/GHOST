import { proofRevision } from "./proof-capture.mjs";

// Must equal boundaryRevision in Sources/GhostCore/Model.hpp.
export const boundaryRevision = 3;

// A native report whose functions may start or end elsewhere than in the
// installed engine. Its results must not be combined with fresh ones.
export function outdated(report) {
  if (report.lua || report.language) return false;
  return report.info?.engineRevision !== proofRevision || report.boundaryRevision !== boundaryRevision;
}

// Refuses two native reports from different engine versions. Differences
// between them could come from the engines and not from the programs.
export function requireSameEngine(projects) {
  const native = projects.filter(({ report }) => !report.lua && !report.language);
  const version = ({ report }) => JSON.stringify([report.info?.engineRevision ?? null, report.boundaryRevision ?? null]);
  if (new Set(native.map(version)).size < 2) return;
  const old = native.filter(({ report }) => outdated(report));
  throw Error("Different GHOST engine versions analyzed these projects, so their functions may not correspond. Reanalyze " +
    (old.length ? old : native).map(({ id }) => id).join(" and ") +
    " in the GHOST app, or save the original file again, then compare.");
}
