import { maxNativeInputBytes } from "./input-limits.mjs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const proofRevision = "10.0-titan.2";
const cli = fileURLToPath(new URL("../dist/GhostCLI", import.meta.url));
const modes = new Set(["auto", "arm64", "x86_64", "x86", "arm", "thumb", "riscv32", "riscv64"]);

// The saved bytes and engine arguments of an approved project, after checking
// that they are the ones its identity was made from.
export function captureInput(db,id,report) {
  const capture = db.prepare(
    "SELECT source, source_hash AS hash FROM projects WHERE approved=1 AND id=?",
  ).get(id);
  if (!capture) throw Error("Project unavailable or access revoked");
  const { source, hash } = capture;
  const { analysisMode: mode, sliceIndex: slice, instructionBudget: budget } = report.info;
  if (!modes.has(mode) || !Number.isInteger(slice) || slice < 0 || slice > 0xffffffff ||
      !Number.isInteger(budget) || budget < 1 || budget > 65536 ||
      !source?.length || source.length > maxNativeInputBytes ||
      hash !== createHash("sha256").update(source).digest("hex"))
    throw Error("Native capture identity cannot be verified. Save the intact original again.");
  const sliceKey = report.info.captureSlice ?? String(slice);
  if (typeof sliceKey !== "string" || !/^\d+$/.test(sliceKey) || Number(sliceKey) !== slice)
    throw Error("Invalid saved native slice identity.");
  const prefix = mode + "|" + sliceKey + "|" + (budget === 32768 ? "" : "budget=" + budget + "|");
  if (id !== createHash("sha256").update(prefix).update(source).digest("hex"))
    throw Error("Native proof profile does not match the saved capture identity.");
  return { cli, source, args: [mode, String(slice), String(budget)] };
}

export function reanalyzeCapture(db,id,report,timeout=30000) {
  const { source, args } = captureInput(db,id,report);
  // Best-effort output is never evidence. Leaving it out also keeps this
  // re-lift inside its time limit.
  const check = spawnSync(cli, ["-", ...args, "--evidence-only"], {
    input: source, timeout, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024,
  });
  if (check.error || check.status !== 0)
    throw Error("Native capture reanalysis did not complete within the analysis budget.");
  const decoded = JSON.parse(check.stdout);
  return decoded;
}

// One request can compare two starts in the same capture. This cache is
// scoped to that request and never outlives its authorization checks.
export function captureVerifier(db, findFunction) {
  const analyzed = new Map();
  return (id, report, address) => {
    if (report.info?.engineRevision !== proofRevision)
      throw Error("Reanalyze and save both inputs with the current native engine before comparing their return values.");
    const candidate = findFunction(report, address);
    if (candidate.semantic?.status !== "modeled")
      throw Error("Expected a fully modeled native function");
    if (!analyzed.has(id)) {
      const decoded = reanalyzeCapture(db,id,report,3500);
      if (decoded.info?.engineRevision !== proofRevision)
        throw Error("Installed native helper does not match the proof engine revision.");
      analyzed.set(id, decoded);
    }
    const fresh = findFunction(analyzed.get(id), address);
    const start = BigInt(fresh.address), end = BigInt(fresh.end);
    const codeSections = analyzed.get(id).sections.filter((section) => {
      const base = BigInt(section.address);
      return section.code && base < end && base + BigInt(section.size) > start;
    });
    if (codeSections.length !== 1)
      throw Error("Native proof interval does not identify one executable section.");
    const evidence = (function_) => {
      const { inputs, ir, ssa, references, status, valueBits } = function_.semantic ?? {};
      return { inputs, ir, ssa, references, status, valueBits };
    };
    if (candidate.end !== fresh.end || !isDeepStrictEqual(evidence(candidate), evidence(fresh)))
      throw Error("Stored proof evidence differs from an independent lift of the saved original bytes.");
    // The translator needs the architectural return-register width.
    return { ...fresh, architecture: analyzed.get(id).info?.architecture };
  };
}
