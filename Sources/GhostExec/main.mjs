import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compileScalar, exploreScalar, ScalarMachine } from "./scalar.mjs";

try {
  if (process.argv[2] === "sym" && process.argv[3] === "--smt") {
    const { runProof } = await import("../GhostProof/main.mjs");
    await runProof("explore", process.argv[4]);
  } else {
    const [kind, file, address, inputs, limit = "128", breakpoint] =
      process.argv.slice(2);
    const steps = Number(limit);
    if (
      !["emu", "sym"].includes(kind) ||
      !file ||
      file === "-" ||
      !/^0x[0-9a-f]{1,16}$/.test(address ?? "") ||
      !inputs ||
      inputs.length > 12288 ||
      !Number.isInteger(steps) ||
      steps < 1 ||
      steps > 1024 ||
      (breakpoint && !/^0x[0-9a-f]{1,16}$/.test(breakpoint))
    )
      throw Error(
        "Usage: GhostEMU FILE ADDRESS INPUTS_JSON [STEPS] [BREAKPOINT] or GhostSYM FILE ADDRESS DOMAINS_JSON [STEPS]",
      );
    const cli = fileURLToPath(new URL("../../dist/GhostCLI", import.meta.url));
    const work = spawnSync(cli, [file], {
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (work.status !== 0) throw Error("GhostCLI could not inspect the input");
    const program = compileScalar(JSON.parse(work.stdout), address);
    const values = JSON.parse(inputs);
    const result =
      kind === "emu"
        ? new ScalarMachine(program, values).run(steps, breakpoint ?? null)
        : exploreScalar(program, values, steps);
    console.log(
      JSON.stringify({
        function: program.name,
        width: program.width,
        provenance: "GhostCore normalized scalar instructions",
        ...result,
      }),
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
