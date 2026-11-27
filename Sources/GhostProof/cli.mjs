import { runProof } from "./main.mjs";

try {
  await runProof(...process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
