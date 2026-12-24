# What reads a function's analysis, and what it does with a partial function

Best-effort output has one place: `semantic.bestEffort`. A normal report does not have it. It exists only in the output of `GhostCLI --best-effort` and `GhostCLI --function`, which nothing in the app, the server or the proof code runs.

A partial function has `status: "partial"` or `"budget"`. Its `ssa`, `lines`, `references`, `inputs` and `liveness` are empty and `normalizedDigest` is null. It does have `ir` (decoded instructions, unmodeled ones marked `opaque`), `diagnostics`, `limitations`, `cfg` and the block-local `pseudocode`. "Reads engine rows" below means those fields. Best-effort lines are never in them.

No reader in this list uses `semantic.bestEffort`. The last column says what would happen if a stored report did contain it, as an imported full export would.

## Refuse a partial function

| Reader | Reads | Partial function | Could best-effort output reach it? |
| --- | --- | --- | --- |
| `Sources/GhostProof/native.mjs` `scalarExpression`, `compareNativeProjections` | status, ir, inputs, ssa, references | Refused, `unsupported` | No. Lines moved into the modeled fields with a forged status are refused too: the IR and SSA are checked. |
| `server/proof-capture.mjs` `captureVerifier` | status, inputs, ir, ssa, references, valueBits | Refused | No. It compares the fields with a new lift made with `--evidence-only`, so a forged status is refused. |
| `Sources/GhostExec/scalar.mjs` `compileScalar` (GhostEMU, GhostSYM) | status, ir, inputs | Refused | No. It runs a normal analysis itself and executes `ir`, not text. |
| `Sources/GhostIntelligence/signatures.mjs` `calleeReads` | status, inputs, ssa, ir, references | No argument evidence | No |
| `Sources/GhostIntelligence/validate-ssa.mjs` | status, ir, ssa, cfg | `unavailable` | No |
| `Sources/GhostIntelligence/types.mjs` | status, ssa | `unavailable` | No |
| `Sources/GhostIntelligence/stack-ranges.mjs` | status, ir | `unresolved` | No |
| `Sources/GhostIntelligence/flow.mjs` | status, ssa, ir, references | `unavailable`, empty graph | No |
| `server/efficiency/compound.mjs` `ghost_compare` with `formal` | status | `unsupported` | No |
| `server/semantics.mjs` and `server/atlas.mjs` function matching | normalizedDigest | Not matched on meaning, the digest is null | No |
| `server/merged-locals.mjs`, SSA names in `server/local-values.mjs` | ssa, lines, references | Skipped | No |

## Show a partial function without a model

| Reader | Partial function | Could best-effort output reach it? |
| --- | --- | --- |
| `server/ghost.mjs` `decompile` | Block-local `pseudocode`, with status and limitations | No |
| `server/function-context.mjs` | Block-local `pseudocode`, labeled "Saved instruction-local fallback" | No |
| `server/diff.mjs` pseudocode view | Compares block-local `pseudocode` | No |
| `server/local-values.mjs`, `server/declaration-view.mjs` | Names locals of recognized buffer loops in `pseudocode` | The view keeps fields it does not know, so `ghost-project inspect` would pass `bestEffort` to the app, which ignores it. |
| `server/efficiency/compound.mjs` `ghost_analyze`, `ghost_evidence` | Block-local `pseudocode`, engine rows; a register trace is labeled heuristic | No |
| `server/semantics.mjs` `get_ir`, `get_ssa`, `get_dataflow` and others | Engine rows, `confidence: "partial evidence"` | No, each tool names the field it reads |
| `Sources/GhostIntelligence/behavior.mjs` | Branches, arithmetic, calls and stack slots from `ir`; no inputs, outputs or reaching stores; opaque rows listed as unresolved | No |
| `Sources/GhostIntelligence/signatures.mjs` `siteEvidence` | A partial *caller* can supply call-site register writes. It uses the engine `ir` rows, checks them against the decoded bytes and stops at an opaque row | No |
| `server/partial-result.mjs`, `replay-blocker` | Follows registers after the first blocker, from decoded instructions | No |
| `Sources/GhostUI/Model.swift` and the views in `Workspace.swift`, `CoverageView.swift`, `DependencyView.swift`, `DeclarationEditor.swift` | Pseudocode tab shows block-local `pseudocode`; SSA lists are empty | No. The decoder has no `bestEffort` property. |

## Store or export

| Reader | Partial function | Could best-effort output reach it? |
| --- | --- | --- |
| `server/evidence.mjs` | An evidence record holds one decoded instruction and its bytes. No status, IR or pseudocode | No |
| `server/knowledge.mjs` | Indexes `ssa` values, none for a partial function | No |
| `server/atlas.mjs` | Indexes name, address and `normalizedDigest` | No |
| `sdk/program.mjs`, `sdk/bridge.mjs` | `ssa` rows, none | No, fixed columns |
| `ghost://project/ID/...` resources | Counts and function headers without `semantic` | No |

`Sources/GhostEMU/image_lab.py` and `leaf_guest.py` run a normal analysis and use its sections, symbols and decoded instructions, which they check against the file's bytes. `Sources/GhostVM` uses segments and sections. Neither reads `semantic` or `pseudocode`. The Lua, JVM, Python, WebAssembly and JavaScript readers use fields with the same names from their own reports, which have no `semantic` object from the native engine.

## Test

`tests/best_effort_readers.mjs`, for ARM64 and x86-64:

1. Runs the library readers on a report whose `bestEffort` throws when read. Every answer must equal the answer without it, and proof and execution must refuse each partial function because it is not fully modeled.
2. Moves best-effort lines into the modeled fields, with four status values including a forged `modeled`. Proof, execution, signature, SSA and saved-capture checks must refuse.
3. Puts a canary in every body of a stored report, then calls every native MCP tool, including the opt-in and write tools, with every choice of every option, reads the resources, captures evidence and builds the indexes. The canary must not appear in any answer or in any other table.

Eight seeded leaks were each caught: the decompile tool and the function context showing a body, proof, execution and SSA validation accepting partial functions, signature code reading a body, evidence storing one and the knowledge index storing one.

The Swift rows were checked by reading the code, not by a test.
