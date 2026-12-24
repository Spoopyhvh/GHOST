import { spawnSync } from "node:child_process";
import { captureInput } from "./proof-capture.mjs";
import { outdated } from "./engine-revision.mjs";

// Below the worker's own limit, so that a slow engine gets a clear answer.
const engineMs = 7000;
const labels = ["modeled", "inferred", "unverified"];

function tally(lines) {
  const out = { modeled: 0, inferred: 0, unverified: 0, declarations: 0 };
  for (const line of lines) out[line.ir === "variable" ? "declarations" : line.confidence]++;
  return out;
}

// The shorter lines, if each names its sources and has no stronger label.
function shorter({ lines, readable, typedReadable }, typed) {
  if (typed) readable = typedReadable;
  if (readable?.status !== "available") return { reason: readable?.reason ?? "The engine gave no readable lines." };
  if (typed && (typeof readable.prototype !== "string" || !Array.isArray(readable.declarations)))
    return { reason: "No inferred signature is available." };
  const sound = readable.lines.every(({ from, address, confidence }) =>
    from?.length && from.every((n) => lines[n]) && address === lines[from[0]].address &&
    (labels.indexOf(confidence) === Math.max(...from.map((n) => labels.indexOf(lines[n].confidence))) ||
      (typed && confidence === "inferred" && from.every((n) => lines[n].confidence === "modeled"))));
  if (!sound) return { reason: "The engine returned readable lines that do not match their sources." };
  return {
    lines: readable.lines.map((line) => ({ ...line, ir: lines[line.from[0]].ir })),
    names: readable.names, hidden: readable.hidden.length,
  };
}

// The labeled body of one partial function, built from the saved bytes and
// never stored. The caller has loaded an approved report. The bytes are read
// under the same check, and the server checks access again before delivery.
export function bestEffortBody(db, id, report, fn, { offset, limit, readable, typed }) {
  const unavailable = (reason) => ({ status: "unavailable", reason });
  if (fn.semantic?.status === "modeled")
    return unavailable("This function is fully modeled. Its lines are in items.");
  if (!["arm64", "x86_64"].includes(report.info.architecture))
    return unavailable("Best-effort output covers ARM64 and x86-64 only.");
  if (outdated(report))
    return unavailable("An older GHOST engine saved this project, and its function boundaries may differ. " +
      "Reanalyze it in the GHOST app, or save the original file again.");
  const { cli, source, args } = captureInput(db, id, report);
  const job = spawnSync(cli, ["-", ...args, typed ? "--types" : readable ? "--readable" : "--function", fn.address], {
    input: source, timeout: engineMs, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024,
  });
  if (job.error?.code === "ETIMEDOUT") return unavailable("The engine did not finish within " + engineMs / 1000 + " seconds.");
  let fresh;
  try { fresh = JSON.parse(job.stdout); } catch {}
  if (job.error || job.status !== 0 || !fresh?.bestEffort)
    return unavailable(fresh?.error ?? fresh?.reason ?? "The engine stopped without a readable result.");
  // A function cut off by the saved report's budget is decoded further here.
  if (fresh.boundaryRevision !== report.boundaryRevision || fresh.address !== fn.address ||
      (fresh.end !== fn.end && !fresh.beyondReportBudget))
    return unavailable("The installed engine finds other bounds for this function. Reanalyze the project.");
  const body = fresh.bestEffort;
  if (body.status !== "available" || fresh.status === "modeled")
    return unavailable(body.reason ?? "The engine gave no reason.");
  if (!body.lines.every((line) => labels.includes(line.confidence)))
    return unavailable("The engine returned a line without a known label.");
  const view = typed || readable ? shorter(body, typed) : null;
  if (view?.reason) return unavailable(view.reason);
  const all = view?.lines ?? body.lines;
  const shown = all.slice(offset, offset + limit);
  const left = [...all.slice(0, offset), ...all.slice(offset + limit)];
  return {
    status: "available",
    warning: typed ? "Partial pseudocode. Types, names and layouts are inferred. Unverified lines depend on unmodeled operations." :
      "Partial, not verified source. modeled: exact translation. inferred: exact if calls follow the " +
      "platform convention. unverified: uses something GHOST does not model.",
    ...(fresh.beyondReportBudget ? { end: fresh.end, beyondReportBudget: true } : {}),
    counts: tally(all),
    lines: shown.map(({ address, ir, text, confidence, why, from }) =>
      ({ address, ...(from ? { from } : { ir }), text, confidence, ...(why ? { why } : {}) })),
    ...(typed ? { prototype: body.typedReadable.prototype, declarations: body.typedReadable.declarations } : {}),
    ...(view ? { style: typed ? "typed" : "readable", names: view.names.filter((n) => shown.some((l) => l.text.includes(n.shown))),
      original: { lines: body.lines.length, hidden: view.hidden } } : {}),
    total: all.length,
    next: offset + limit < all.length ? offset + limit : null,
    // What this page leaves out, by label.
    omitted: left.length ? { lines: left.length, ...tally(left) } : null,
    limitations: body.limitations,
  };
}
