// Build a disposable synthetic fixture store and print its identifiers.
import { buildFixture } from "./fixture.mjs";
const f = buildFixture({ prefix: process.argv[2] ?? "ghost-eff-codex-" });
console.log(JSON.stringify({ store: f.env.GHOST_STORE, ids: f.ids, fns: f.fns, evidence: f.evidence, investigation: f.investigation }, null, 1));
