import { proofRevision } from "./proof-capture.mjs";

// Must equal boundaryRevision in Sources/GhostCore/Model.hpp.
export const boundaryRevision = 3;

// A native report whose functions may start or end elsewhere than in the
// installed engine. Its results must not be combined with fresh ones.
export function outdated(report) {
  if (report.lua || report.language) return false;
  return report.info?.engineRevision !== proofRevision || report.boundaryRevision !== boundaryRevision;
}
