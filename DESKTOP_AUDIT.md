# Native workspace verification

On an Apple M4 running macOS 27.2.1, the audit exercised the SwiftUI app through its native accessibility interface. The first run used a copy of the built 8.1 app with a dedicated bundle identifier, an ad hoc signature and a separate GHOST_STORE. The second run used a recompiled SwiftUI executable in a second signed copy with an empty store. Both copies passed deep, strict signature verification. The app was closed after each run.

## Confirmed defect and repair

**UI-01 · Medium.** Selecting a Lua prototype or changing its view could leave the right pane empty even though GhostLua had returned rows. The app screenshot showed an empty Decompiled view for prototype f2. The CLI returned six statements for that same prototype, including a multiple-return operation. The old SwiftUI layout reused a lazy container across different sets of rows. Scoping its identity to the selected representation and prototype restored rendering without changing the analysis or switching off virtualization.

The repeatable desktop regression selected f2, checked its LOADK at file offset 184, inspected two exact pseudocode statements, found CFG nodes b0 and b5, and followed the unreachable b5 node back to bytecode containing RETURN0 at offset 204. The original run failed on the first prototype-specific rendering check. The repaired build completed the same sequence. This verifies selection, visible rows and the return to the bytecode tab. It does not establish the pixel scroll position for off-screen instructions.

[Blank prototype pane](dist/v81/desktop/57-lua-prototype.jpg) · [Repaired pseudocode](dist/v81/desktop/59-rebuilt-pseudocode.jpg) · [Repaired control flow](dist/v81/desktop/60-rebuilt-cfg.jpg) · [Machine result](dist/v81/desktop/lua-desktop-green.json)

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

[Interactions](dist/v81/desktop/workflows.json) · [Private registry checks](dist/v81/desktop/private-registry.json) · [Evidence history](dist/v81/desktop/18-history.jpg) · [Restored investigation](dist/v81/desktop/46-restored-investigation.jpg) · [Proof inspector](dist/v81/desktop/30-proof-result.jpg)

## Reproduce the Lua desktop regression

Build the app and open `fixtures/lua-bytecode/lua-5.4.8-open-tuples.luac` in its native workspace. In a native CUA session, select the target app by its full path. Import `tests/audit_lua_workspace.mjs` from the checkout and pass the app binding to `checkLuaWorkspace(app)`. The helper reads the accessibility tree after each navigation and checks the corresponding function-specific contents. It requires a logged-in macOS desktop and accessibility access from the test client.

[Regression helper](tests/audit_lua_workspace.mjs)
