# Native workspace verification

On an Apple M4 running macOS 27.2.1, the audit exercised the SwiftUI app through its native accessibility interface. The first run used a copy of the built 8.1 app with a dedicated bundle identifier, an ad hoc signature and a separate GHOST_STORE. The second run used a recompiled SwiftUI executable in a second signed copy with an empty store. Both copies passed deep, strict signature verification. The app was closed after each run.

## Confirmed defect and repair

**UI-01 · Medium.** Selecting a Lua prototype or changing its view could leave the right pane empty even though GhostLua had returned rows. The app screenshot showed an empty Decompiled view for prototype f2. The CLI returned six statements for that same prototype, including a multiple-return operation. The old SwiftUI layout reused a lazy container across different sets of rows. Scoping its identity to the selected representation and prototype restored rendering without changing the analysis or switching off virtualization.

The repeatable desktop regression selected f2, checked its LOADK at file offset 184, inspected two exact pseudocode statements, found CFG nodes b0 and b5, and followed the unreachable b5 node back to bytecode containing RETURN0 at offset 204. The original run failed on the first prototype-specific rendering check. The repaired build completed the same sequence. This verifies selection, visible rows and the return to the bytecode tab. It does not establish the pixel scroll position for off-screen instructions.

[Blank prototype pane](../dist/v81/desktop/57-lua-prototype.jpg) · [Repaired pseudocode](../dist/v81/desktop/59-rebuilt-pseudocode.jpg) · [Repaired control flow](../dist/v81/desktop/60-rebuilt-cfg.jpg) · [Machine result](../dist/v81/desktop/lua-desktop-green.json)

## Workflows observed

| Workflow | Direct observation |
|---|---|
| Native file and representations | Opened a locally compiled ARM64 object. Assembly showed 22 instructions and three functions. Pseudocode displayed stack variables, IR displayed a 64-bit load, SSA linked the load to its definition, and Hex displayed the Mach-O header. |
| Address and graph navigation | Going to 0xc displayed an eight-byte stack read. The definition link navigated to the store at 0x4. The CFG node navigated to 0x0. Selecting the load in Dependencies showed its input and reaching store. Go to 0xc returned to the instruction inspector. |
| Private project | Command-S logged a private save. The saved project's entry in Settings reopened the object. The app logged the restored project name. |
| Evidence | Captured an attributed observation at 0x0, checked its bytes, edited its note, saved revision 2 and viewed both attributed entries in History. The sharing button opened the explicit confirmation. Automatic approval review rejected confirming disclosure to MCP clients. The dialog was cancelled. The database independently recorded a private project and private evidence. |
| Investigation | Created an objective, hypothesis and checkpoint, closed Research Records, reopened the saved project and verified the restored claim, pending status, author and checkpoint label. |
| Annotation | Applied a comment, invoked the undo and redo shortcuts and observed the completed redo log and restored comment. A separate database regression verified individual undo and redo states. |
| Proof inspector | Loaded the bundled finite-array specification and pressed Run Proof. The view displayed the Z3 result, eight-bit words, four solver checks, alias evidence and model assumptions. |
| Offline and activity | Enabling private offline mode disabled access to approved projects and the HTTP start control. The local database recorded offline=1. Opened the activity sheet and observed its refresh and export controls. |
| Lua | Opened the stock Lua 5.4 open-tuples fixture. Bytecode showed seven prototypes, real instructions and file offsets. The repaired prototype view displayed modeled statements and CFG navigation. |

Only the selected GHOST windows were captured. The log omits unrelated entries in the system file chooser. Desktop verification did not exercise Keychain operations, an HTTP server launch, final GUI sharing approval, drag-and-drop, exported files, sustained cancellation, every format-specific tab or every visible control. The desktop activity used no public endpoint. The test results for the headless transports and their explicitly configured test stores are documented separately.

[Interactions](../dist/v81/desktop/workflows.json) · [Private registry checks](../dist/v81/desktop/private-registry.json) · [Evidence history](../dist/v81/desktop/18-history.jpg) · [Restored investigation](../dist/v81/desktop/46-restored-investigation.jpg) · [Proof inspector](../dist/v81/desktop/30-proof-result.jpg)

## Reproduce the Lua desktop regression

Build the app and open `fixtures/lua-bytecode/lua-5.4.8-open-tuples.luac` in its native workspace. In a native CUA session, select the target app by its full path. Import `tests/audit_lua_workspace.mjs` from the checkout and pass the app binding to `checkLuaWorkspace(app)`. The helper reads the accessibility tree after each navigation and checks the corresponding function-specific contents. It requires a logged-in macOS desktop and accessibility access from the test client.

[Regression helper](../tests/audit_lua_workspace.mjs)

## Native dependency graph latency

Two ad hoc signed copies of the 8.0 and 8.1 packages used separate disposable registries and displayed the same 22-instruction ARM64 object. The fixture SHA-256 was `15270f254a7fe41cfbc931aea858ad4a7d5ade25fd1691eac5190c18eb5dec31`. Each copy received one warmup. Seven measured rounds alternated which build went first. The test checked the graph contents in every trial.

| Native action | 8.0 median (range), ms | 8.1 median (range), ms |
|---|---:|---:|
| Click Dependencies until the _stack_wide sheet and input at 0x0 are accessible | 1016.94 (946.92–1309.39) | 941.01 (909.92–1418.65) |
| Click the load until the graph exposes the input, store and selected load | 893.14 (841.42–914.64) | 880.21 (869.16–901.47) |
| Read the accessibility tree of the already visible graph | 86.37 (63.24–101.67) | 90.68 (73.17–102.12) |

These durations include action dispatch, possible window activation and macOS accessibility observation. Seven trials and a three-node path do not establish a broad rendering speedup. The p90 nearest-rank estimator selects the sample maximum at this size. The timer started after both apps had launched and analyzed the fixture. Cold application startup remains unmeasured here.

To repeat, open independent copies of both versions on the ARM64 O2 object built from `fixtures/native_stack.c` with `-fomit-frame-pointer -fno-stack-protector`. Select the start of `_stack_wide` in each. Pass their native CUA bindings to `measureGraph(before, after)` in the helper below.

[Per-trial measurements](../dist/v81/desktop/graph-times.json) · [Benchmark helper](../tests/audit_graph_desktop.mjs)

## Fresh process startup

A compiled macOS probe launched each test copy five times with a new temporary registry and HOME. It timed the interval from immediately before Process.run() to AppKit launch completion and to the first accessible window owned by that PID. It verified the child PID, bundle identifier and executable path before querying the window attribute. The probe took no screenshots and requested no permission changes. It terminated and waited for each child before starting the next trial. All ten PIDs were distinct and were verified gone after the test.

| Metric | 8.0 median (range), ms | 8.1 median (range), ms |
|---|---:|---:|
| AppKit isFinishedLaunching | 123.93 (119.65–124.58) | 123.03 (119.42–125.01) |
| First accessible window of the child PID | 349.18 (342.00–367.30) | 363.69 (357.30–381.25) |

Trial order alternated by pair. The macOS disk and shared-library caches were left under system control. Each launch opened an empty workspace. The first-window metric includes accessibility availability and polling. Five same-host runs cannot attribute the 14.51 ms higher first-window median to a product change.

Compile `tests/audit_native_startup.swift` with `/usr/bin/swiftc -O` and pass two isolated signed bundle copies in 8.0, 8.1 order. The probe requires their bundle identifiers to be `studio.ghost.integrity81.graphbefore` and `studio.ghost.integrity81.graphafter`, respectively. The first-window observation requires existing accessibility access. AppKit launch completion is collected independently.

[Raw startup observations](../dist/v81/desktop/startup-times.json) · [Startup probe](../tests/audit_native_startup.swift)

## Ascension 9.0 signed candidate

The desktop check used a separately identified copy of the signed application on Apple Silicon. The copy had an ad hoc signature and a dedicated offline project store. Its Mach-O UI text section and selected packaged analysis components matched the release bundle. The registry contained two test-owned inputs imported by the preserved 8.1 project manager. [Bundle identities](../dist/v90/desktop/final/setup.json)

| Workflow | Observed outcome |
| --- | --- |
| Native Coverage | The ARM64 stack-join function showed seven recognized instructions, a closed direct graph, byte-level stack SSA and modeled whole-function output. An uninitialized eight-byte load produced partial output and incomplete memory effects. |
| Diagnostic navigation | The first candidate linked to the function entry at `0x88`. After the lifter repair, selecting the diagnostic opened Assembly on `ldr x0, [sp]` at `0x90`, file offset `0x1c8`. |
| First-open legacy permissions | Two inherited grants appeared as unreviewed with access paused. Holding both kept access paused. Revoking one left the other held. The offline status stayed enabled. |
| Local backup | The Settings chooser wrote a 290,816-byte SQLite database to the disposable backup directory. Its integrity and foreign-key checks passed. Its two original inputs, approval flags, review decisions and pending row matched the live registry. |
| Lua prototype navigation | Lua 5.4 prototype `f2` showed the instructions at file offsets 184–204, the open multiple-return expression, and an unreachable CFG block that navigated back to bytecode. |

The final run recorded 16 accessibility observations and nine app-window screenshots. Both project approvals were zero in the resulting registry and in its backup. No MCP request was recorded there. The native UI check covered holding and revocation. The separate store and protocol regressions cover explicit restoration and evidence sharing. [Final desktop assertions](../dist/v90/desktop/final/verification.json) · [Accessibility observations](../dist/v90/desktop/final/accessibility.json) · [Corrected load destination](../dist/v90/desktop/final/diagnostic-jump.jpg) · [Verified backup](../dist/v90/desktop/final/backup-complete.jpg)

### Repeating the check

1. From the built checkout, run `python3 tests/ascension_desktop_stage.py --baseline /path/to/built-8.1 --evidence /path/to/new-evidence-dir`. The generated `setup.json` identifies the copied bundle, both owned inputs and the isolated registry. The script verifies the original signature and the copied UI code.
2. Launch the bundle identified by `setup.json` with its native fixture. Target the unique test bundle ID in a native CUA session. Run `checkNativeCoverage(app)` from `tests/ascension_desktop.mjs`. The test requires the observed link destination to match the known eight-byte load.
3. Open Settings and select **Review legacy grants**. Run `checkPausedReview(app)` from the same module. Select **Hold all unreviewed**, verify two held rows, then revoke the native fixture and verify one remains held. Close the sheet. Use **Back up workspace** to save to the test root's `owned-backup` folder and wait for the verified filename.
4. Open the owned Lua fixture. Run `checkLuaWorkspace(app)` from `tests/audit_lua_workspace.mjs`. Quit the isolated copy before independently reading its database. The verifier consumes `cuatests.json` containing the three returned results under `coverage`, `review` and `lua`, and `accessibility.json` containing the recorded observations with a `tree` string per event.
5. Run `python3 tests/ascension_desktop_verify.py /path/to/new-evidence-dir` to check the published backup against the registry, original inputs and observed application message.
